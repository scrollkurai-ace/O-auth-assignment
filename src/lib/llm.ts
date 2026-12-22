import 'server-only';
import { GoogleGenAI, type GenerateContentConfig, type GroundingMetadata } from '@google/genai';
import type { z } from 'zod';
import {
  DEFAULT_GEMINI_JUDGE_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GEMINI_TIMEOUT_MS,
  DEFAULT_GROQ_MODEL,
  DEFAULT_GROQ_TIMEOUT_MS,
  GROQ_CHAT_COMPLETIONS_URL,
  buildJsonRepairPrompt,
  extractHttpStatus,
  isTransientLlmError,
  isTransientLlmStatus,
  parseRetryAfterMs,
  safeZodToJsonSchema,
  sanitizeProviderError,
  withTransientRetry,
} from './llm-core';
import { redactSecrets } from './security/redact';

export {
  DEFAULT_GEMINI_JUDGE_MODEL,
  DEFAULT_GEMINI_MODEL,
  DEFAULT_GEMINI_TIMEOUT_MS,
  DEFAULT_GROQ_MODEL,
  DEFAULT_GROQ_TIMEOUT_MS,
  GROQ_CHAT_COMPLETIONS_URL,
  redactSecrets,
};

export type LlmProvider = 'gemini' | 'groq';

export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
}

export interface GroundingSource {
  url: string;
  title: string;
}

export interface RouterTextResult {
  text: string;
  provider: LlmProvider;
  model: string;
  fallbackUsed: boolean;
  searchGrounded: boolean;
  latencyMs: number;
  usage: LlmUsage;
  groundingSources: GroundingSource[];
  searchQueries: string[];
  fallbackReason?: string;
}

export interface RouterStructuredResult<T> {
  data: T;
  rawText: string;
  provider: LlmProvider;
  model: string;
  fallbackUsed: boolean;
  searchGrounded: boolean;
  latencyMs: number;
  usage: LlmUsage;
  groundingSources: GroundingSource[];
  searchQueries: string[];
  fallbackReason?: string;
}

export interface RouterCallOptions {
  prompt: string;
  systemInstruction?: string;
  geminiModel?: string;
  groqModel?: string;
  temperature?: number;
  maxOutputTokens?: number;
  useSearch?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  /** Test-only toggle (used by /api/health?testFailover=true) to simulate a Gemini 429 error. */
  simulateGemini429?: boolean;
  /** Optional JSON schema passed to Gemini responseJsonSchema for structured outputs. */
  responseJsonSchema?: Record<string, unknown> | null;
}

export function getGeminiApiKey(): string {
  return process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim() || '';
}

export function getGroqApiKey(): string {
  return process.env.GROQ_API_KEY?.trim() || '';
}

export function isGeminiConfigured(): boolean {
  return getGeminiApiKey().length > 0;
}

export function isGroqConfigured(): boolean {
  return getGroqApiKey().length > 0;
}

export function getGeminiModel(): string {
  return process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
}

export function getGeminiJudgeModel(): string {
  return (
    process.env.GEMINI_FAST_MODEL?.trim() ||
    process.env.GEMINI_JUDGE_MODEL?.trim() ||
    DEFAULT_GEMINI_JUDGE_MODEL
  );
}

export function getGeminiFastModel(): string {
  return getGeminiJudgeModel();
}

export function getGroqModel(): string {
  return process.env.GROQ_MODEL?.trim() || DEFAULT_GROQ_MODEL;
}

export function isSearchGroundingEnabled(): boolean {
  return (process.env.GEMINI_USE_SEARCH_GROUNDING ?? 'true').toLowerCase() !== 'false';
}

class FailoverEligibleError extends Error {
  public readonly statusCode: number | null;
  public readonly timedOut: boolean;
  public readonly retryAfterMs: number | null;

  constructor(
    message: string,
    statusCode: number | null = null,
    timedOut = false,
    retryAfterMs: number | null = null
  ) {
    super(redactSecrets(message));
    this.name = 'FailoverEligibleError';
    this.statusCode = statusCode;
    this.timedOut = timedOut;
    this.retryAfterMs = retryAfterMs;
  }
}

function extractStatusCode(err: unknown): number | null {
  return extractHttpStatus(err);
}

function shouldFailoverToGroq(err: unknown): { eligible: boolean; reason: string } {
  if (err instanceof FailoverEligibleError) {
    return { eligible: true, reason: err.message };
  }
  const status = extractStatusCode(err);
  if (isTransientLlmStatus(status)) {
    return { eligible: true, reason: `Gemini HTTP ${status}` };
  }
  if (isTransientLlmError(err)) {
    const msg = err instanceof Error ? err.message : String(err);
    return { eligible: true, reason: sanitizeProviderError(msg) };
  }
  const msg = err instanceof Error ? err.message : String(err);
  return { eligible: false, reason: sanitizeProviderError(msg) };
}

function combineAbortSignals(
  parent?: AbortSignal,
  timeoutMs = DEFAULT_GEMINI_TIMEOUT_MS
): { signal: AbortSignal; cleanup: () => void; didTimeout: () => boolean } {
  const controller = new AbortController();
  let timedOut = false;

  const onParentAbort = () => {
    controller.abort(parent?.reason ?? new Error('Request aborted'));
  };

  if (parent) {
    if (parent.aborted) {
      controller.abort(parent.reason ?? new Error('Request aborted'));
    } else {
      parent.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  let timer: ReturnType<typeof setTimeout> | null = null;
  if (timeoutMs > 0 && !controller.signal.aborted) {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(new Error(`Timeout after ${timeoutMs}ms`));
    }, timeoutMs);
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      if (timer) clearTimeout(timer);
      if (parent) parent.removeEventListener('abort', onParentAbort);
    },
    didTimeout: () => timedOut,
  };
}

let cachedGeminiClient: GoogleGenAI | null = null;
let cachedGeminiKey: string | null = null;

function getGeminiClient(): GoogleGenAI {
  const key = getGeminiApiKey();
  if (!key) {
    throw new Error('GEMINI_API_KEY is not configured.');
  }
  if (!cachedGeminiClient || cachedGeminiKey !== key) {
    cachedGeminiClient = new GoogleGenAI({ apiKey: key });
    cachedGeminiKey = key;
  }
  return cachedGeminiClient;
}

function extractGroundingInfo(metadata?: GroundingMetadata): {
  sources: GroundingSource[];
  queries: string[];
} {
  const sources: GroundingSource[] = [];
  const seen = new Set<string>();
  for (const chunk of metadata?.groundingChunks ?? []) {
    const uri = chunk.web?.uri?.trim();
    if (!uri || seen.has(uri)) continue;
    try {
      const parsed = new URL(uri);
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') continue;
      seen.add(uri);
      sources.push({
        url: parsed.toString(),
        title: chunk.web?.title?.trim() || parsed.hostname,
      });
    } catch {
      // ignore invalid URI
    }
  }
  const queries = (metadata?.webSearchQueries ?? []).filter((q): q is string => Boolean(q?.trim()));
  return { sources, queries };
}

function stripTrailingCommasAndFences(raw: string): string {
  let cleaned = raw.trim();
  const fenceMatch = cleaned.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenceMatch) cleaned = fenceMatch[1].trim();
  let out = '';
  let inString = false;
  let escape = false;
  for (let i = 0; i < cleaned.length; i += 1) {
    const ch = cleaned[i];
    if (escape) {
      out += ch;
      escape = false;
      continue;
    }
    if (ch === '\\' && inString) {
      out += ch;
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      out += ch;
      continue;
    }
    if (!inString && ch === ',') {
      let j = i + 1;
      while (j < cleaned.length && /\s/.test(cleaned[j])) j += 1;
      if (cleaned[j] === '}' || cleaned[j] === ']') continue;
    }
    out += ch;
  }
  return out;
}

function extractJsonFromText(raw: string): unknown {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('Empty LLM response when expecting JSON.');
  const tryParse = (s: string): { ok: true; value: unknown } | { ok: false } => {
    try {
      return { ok: true, value: JSON.parse(s) };
    } catch {
      try {
        return { ok: true, value: JSON.parse(stripTrailingCommasAndFences(s)) };
      } catch {
        return { ok: false };
      }
    }
  };
  const direct = tryParse(trimmed);
  if (direct.ok) return direct.value;
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    const fenced = tryParse(fenceMatch[1].trim());
    if (fenced.ok) return fenced.value;
  }
  const firstObj = trimmed.indexOf('{');
  const lastObj = trimmed.lastIndexOf('}');
  const firstArr = trimmed.indexOf('[');
  const lastArr = trimmed.lastIndexOf(']');
  const candidates: Array<[number, number]> = [];
  if (firstObj !== -1 && lastObj > firstObj) candidates.push([firstObj, lastObj + 1]);
  if (firstArr !== -1 && lastArr > firstArr) candidates.push([firstArr, lastArr + 1]);
  candidates.sort((a, b) => a[0] - b[0]);
  for (const [start, end] of candidates) {
    const sliced = tryParse(trimmed.slice(start, end));
    if (sliced.ok) return sliced.value;
  }
  throw new Error('Failed to extract valid JSON from LLM response.');
}

async function callGemini(
  opts: RouterCallOptions,
  expectJson: boolean
): Promise<Omit<RouterTextResult, 'fallbackUsed' | 'fallbackReason'>> {
  if (opts.simulateGemini429) {
    throw new FailoverEligibleError('Simulated Gemini HTTP 429 (rate limit)', 429, false);
  }

  const startedAt = Date.now();
  const model = opts.geminiModel?.trim() || getGeminiModel();
  const client = getGeminiClient();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_GEMINI_TIMEOUT_MS;
  const { signal, cleanup, didTimeout } = combineAbortSignals(opts.signal, timeoutMs);

  const wantSearch = Boolean(opts.useSearch && isSearchGroundingEnabled());
  const config: GenerateContentConfig = {
    temperature: opts.temperature ?? 0.1,
    maxOutputTokens: opts.maxOutputTokens ?? 4096,
    abortSignal: signal,
    automaticContinuation: false,
  };

  if (opts.systemInstruction?.trim()) {
    config.systemInstruction = opts.systemInstruction.trim();
  }
  if (wantSearch) {
    config.tools = [{ googleSearch: {} }];
  }
  if (expectJson) {
    config.responseMimeType = 'application/json';
    if (opts.responseJsonSchema) {
      config.responseJsonSchema = opts.responseJsonSchema;
    }
  }

  try {
    const invoke = async (cfg: GenerateContentConfig) =>
      withTransientRetry(
        () =>
          client.models.generateContent({
            model,
            contents: opts.prompt,
            config: cfg,
          }),
        { maxRetries: 2, maxDelayMs: 6_000, signal }
      );

    let response;
    try {
      response = await invoke(config);
    } catch (firstErr) {
      // Fallback if a model rejects combining googleSearch with JSON schema output
      if (wantSearch && expectJson && extractStatusCode(firstErr) === 400) {
        const relaxedConfig: GenerateContentConfig = { ...config };
        delete relaxedConfig.responseMimeType;
        delete relaxedConfig.responseJsonSchema;
        response = await invoke(relaxedConfig);
      } else {
        throw firstErr;
      }
    }

    const meta = response.usageMetadata;
    const inputTokens = (meta?.promptTokenCount ?? 0) + (meta?.toolUsePromptTokenCount ?? 0);
    const outputTokens = (meta?.candidatesTokenCount ?? 0) + (meta?.thoughtsTokenCount ?? 0);
    const grounding = extractGroundingInfo(response.candidates?.[0]?.groundingMetadata);

    return {
      text: response.text ?? '',
      provider: 'gemini',
      model,
      searchGrounded: wantSearch && (grounding.sources.length > 0 || grounding.queries.length > 0),
      latencyMs: Date.now() - startedAt,
      usage: {
        inputTokens,
        outputTokens,
        totalTokens: inputTokens + outputTokens,
      },
      groundingSources: grounding.sources,
      searchQueries: grounding.queries,
    };
  } catch (err) {
    if (didTimeout()) {
      throw new FailoverEligibleError(`Gemini timed out after ${timeoutMs}ms`, null, true);
    }
    const status = extractStatusCode(err);
    const msg = sanitizeProviderError(err instanceof Error ? err.message : String(err));
    if (isTransientLlmStatus(status)) {
      throw new FailoverEligibleError(`Gemini HTTP ${status}: ${msg}`, status, false);
    }
    throw new Error(`Gemini error (${model}): ${msg}`);
  } finally {
    cleanup();
  }
}

async function callGroq(
  opts: RouterCallOptions,
  expectJson: boolean
): Promise<Omit<RouterTextResult, 'fallbackUsed' | 'fallbackReason'>> {
  const apiKey = getGroqApiKey();
  if (!apiKey) {
    throw new Error('GROQ_API_KEY is not configured for fallback.');
  }

  const startedAt = Date.now();
  const model = opts.groqModel?.trim() || getGroqModel();
  const timeoutMs = Math.max(opts.timeoutMs ?? DEFAULT_GROQ_TIMEOUT_MS, 5_000);
  const { signal, cleanup, didTimeout } = combineAbortSignals(opts.signal, timeoutMs);

  const messages: Array<{ role: 'system' | 'user'; content: string }> = [
    {
      role: 'system',
      content:
        'You have NO tools, functions, or web search access. Do NOT attempt any tool call. Answer strictly using plain text or JSON from the provided prompt.',
    },
  ];
  if (opts.systemInstruction?.trim()) {
    messages.push({ role: 'system', content: opts.systemInstruction.trim() });
  }
  if (expectJson) {
    messages.push({
      role: 'system',
      content: 'Return ONLY a valid JSON object matching the requested schema. Do not include commentary.',
    });
  }
  messages.push({ role: 'user', content: opts.prompt });

  const body: Record<string, unknown> = {
    model,
    messages,
    temperature: opts.temperature ?? 0.1,
    // Reasoning models need >=512 for JSON; cap at 4,096 so Groq 8,000 TPM limits don't instant-429
    max_tokens: Math.min(
      Math.max(opts.maxOutputTokens ?? 4096, expectJson ? 512 : 32),
      4096
    ),
  };
  if (expectJson) {
    body.response_format = { type: 'json_object' };
  }

  try {
    const { parsed } = await withTransientRetry(
      async () => {
        const res = await fetch(GROQ_CHAT_COMPLETIONS_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify(body),
          signal,
        });

        const rawText = await res.text();
        if (!res.ok) {
          const retryAfterMs = parseRetryAfterMs(res.headers.get('retry-after'), 8_000);
          const err = new Error(
            `Groq HTTP ${res.status}: ${sanitizeProviderError(rawText)}`
          ) as Error & { status?: number; retryAfterMs?: number | null };
          err.status = res.status;
          err.retryAfterMs = retryAfterMs;
          throw err;
        }

        return {
          parsed: JSON.parse(rawText) as {
            model?: string;
            choices?: Array<{ message?: { content?: string | null } }>;
            usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
          },
        };
      },
      { maxRetries: 2, maxDelayMs: 6_000, signal }
    );

    const text = parsed.choices?.[0]?.message?.content ?? '';
    const inputTokens = parsed.usage?.prompt_tokens ?? 0;
    const outputTokens = parsed.usage?.completion_tokens ?? 0;
    const totalTokens = parsed.usage?.total_tokens ?? inputTokens + outputTokens;

    return {
      text,
      provider: 'groq',
      model: parsed.model || model,
      // Honest search handling: Groq has no native Google Search grounding
      searchGrounded: false,
      latencyMs: Date.now() - startedAt,
      usage: { inputTokens, outputTokens, totalTokens },
      groundingSources: [],
      searchQueries: [],
    };
  } catch (err) {
    if (didTimeout()) {
      throw new Error(`Groq timed out after ${timeoutMs}ms`);
    }
    throw new Error(redactSecrets(err instanceof Error ? err.message : String(err)));
  } finally {
    cleanup();
  }
}

/**
 * Generates plain text via Gemini primary, automatically failing over to Groq
 * on HTTP 429, 500, 503, timeout (>15s default), or explicit simulated 429.
 */
export async function generateText(opts: RouterCallOptions): Promise<RouterTextResult> {
  const canTryGemini = isGeminiConfigured() || Boolean(opts.simulateGemini429);
  if (canTryGemini) {
    try {
      const res = await callGemini(opts, false);
      return { ...res, fallbackUsed: false };
    } catch (err) {
      const decision = shouldFailoverToGroq(err);
      if (decision.eligible && isGroqConfigured() && !opts.signal?.aborted) {
        const groqRes = await callGroq(opts, false);
        return {
          ...groqRes,
          fallbackUsed: true,
          searchGrounded: false,
          fallbackReason: decision.reason,
        };
      }
      throw new Error(redactSecrets(err instanceof Error ? err.message : String(err)));
    }
  }

  if (isGroqConfigured()) {
    const groqRes = await callGroq(opts, false);
    return {
      ...groqRes,
      fallbackUsed: true,
      searchGrounded: false,
      fallbackReason: 'GEMINI_API_KEY not configured',
    };
  }

  throw new Error('Neither GEMINI_API_KEY nor GROQ_API_KEY is configured.');
}

/**
 * Generates structured JSON validated against a Zod schema with Gemini primary
 * and automatic failover to Groq (`response_format: { type: "json_object" }`).
 */
export async function generateStructured<T>(
  opts: RouterCallOptions & { schema: z.ZodType<T> }
): Promise<RouterStructuredResult<T>> {
  const jsonPrompt = `${opts.prompt}\n\nRespond with ONLY valid JSON (no markdown commentary outside JSON).`;
  const responseJsonSchema = safeZodToJsonSchema(opts.schema);
  const callOpts = { ...opts, prompt: jsonPrompt, responseJsonSchema };
  const canTryGemini = isGeminiConfigured() || Boolean(opts.simulateGemini429);

  let rawResult: RouterTextResult;
  if (canTryGemini) {
    try {
      const res = await callGemini(callOpts, true);
      rawResult = { ...res, fallbackUsed: false };
    } catch (err) {
      const decision = shouldFailoverToGroq(err);
      if (decision.eligible && isGroqConfigured() && !opts.signal?.aborted) {
        const groqRes = await callGroq(callOpts, true);
        rawResult = {
          ...groqRes,
          fallbackUsed: true,
          searchGrounded: false,
          fallbackReason: decision.reason,
        };
      } else {
        throw new Error(sanitizeProviderError(err instanceof Error ? err.message : String(err)));
      }
    }
  } else if (isGroqConfigured()) {
    const groqRes = await callGroq(callOpts, true);
    rawResult = {
      ...groqRes,
      fallbackUsed: true,
      searchGrounded: false,
      fallbackReason: 'GEMINI_API_KEY not configured',
    };
  } else {
    throw new Error('Neither GEMINI_API_KEY nor GROQ_API_KEY is configured.');
  }

  let parsedValid: T | null = null;
  let lastValidationError = '';

  try {
    const parsedJson = extractJsonFromText(rawResult.text);
    const validated = opts.schema.safeParse(parsedJson);
    if (validated.success) {
      parsedValid = validated.data;
    } else {
      lastValidationError = validated.error.message.slice(0, 300);
    }
  } catch (err) {
    lastValidationError = err instanceof Error ? err.message : String(err);
  }

  // One targeted JSON repair call including the target JSON Schema and validation error
  if (parsedValid === null && !opts.signal?.aborted) {
    const repairPrompt = buildJsonRepairPrompt(lastValidationError, rawResult.text, opts.schema);

    try {
      const repaired = await generateText({
        ...opts,
        prompt: repairPrompt,
        useSearch: false,
        simulateGemini429: opts.simulateGemini429,
      });
      const reparsed = extractJsonFromText(repaired.text);
      const revalidated = opts.schema.safeParse(reparsed);
      if (revalidated.success) {
        parsedValid = revalidated.data;
        rawResult = {
          ...rawResult,
          text: repaired.text,
          provider: repaired.provider,
          model: repaired.model,
          fallbackUsed: rawResult.fallbackUsed || repaired.fallbackUsed,
          latencyMs: rawResult.latencyMs + repaired.latencyMs,
          usage: {
            inputTokens: rawResult.usage.inputTokens + repaired.usage.inputTokens,
            outputTokens: rawResult.usage.outputTokens + repaired.usage.outputTokens,
            totalTokens: rawResult.usage.totalTokens + repaired.usage.totalTokens,
          },
        };
      } else {
        lastValidationError = revalidated.error.message.slice(0, 300);
      }
    } catch (repairErr) {
      lastValidationError = redactSecrets(
        repairErr instanceof Error ? repairErr.message : String(repairErr)
      ).slice(0, 300);
    }
  }

  if (parsedValid === null) {
    throw new Error(
      `Structured LLM output (${rawResult.provider}/${rawResult.model}) failed Zod validation after 1 repair attempt: ${lastValidationError}`
    );
  }

  return {
    data: parsedValid,
    rawText: rawResult.text,
    provider: rawResult.provider,
    model: rawResult.model,
    fallbackUsed: rawResult.fallbackUsed,
    searchGrounded: rawResult.searchGrounded,
    latencyMs: rawResult.latencyMs,
    usage: rawResult.usage,
    groundingSources: rawResult.groundingSources,
    searchQueries: rawResult.searchQueries,
    fallbackReason: rawResult.fallbackReason,
  };
}

/**
 * Cheap 1-token readiness ping for /api/health.
 */
export async function pingGemini(): Promise<{ status: string; model: string; latencyMs?: number }> {
  const model = getGeminiModel();
  if (!isGeminiConfigured()) {
    return { status: 'not_configured', model };
  }
  const startedAt = Date.now();
  try {
    await callGemini(
      {
        prompt: 'Reply with OK',
        geminiModel: model,
        maxOutputTokens: 32,
        temperature: 0,
        useSearch: false,
        timeoutMs: 8_000,
      },
      false
    );
    return { status: 'ok', model, latencyMs: Date.now() - startedAt };
  } catch (err) {
    const status = extractStatusCode(err);
    const msg = redactSecrets(err instanceof Error ? err.message : String(err));
    return {
      status: status ? `http_${status}: ${msg.slice(0, 140)}` : msg.slice(0, 180),
      model,
      latencyMs: Date.now() - startedAt,
    };
  }
}

/**
 * Cheap 1-token readiness ping for Groq in /api/health.
 */
export async function pingGroq(): Promise<{ status: string; model: string; latencyMs?: number }> {
  const model = getGroqModel();
  if (!isGroqConfigured()) {
    return { status: 'not_configured', model };
  }
  const startedAt = Date.now();
  try {
    await callGroq(
      {
        prompt: 'Reply with OK',
        groqModel: model,
        maxOutputTokens: 32,
        temperature: 0,
        timeoutMs: 8_000,
      },
      false
    );
    return { status: 'ok', model, latencyMs: Date.now() - startedAt };
  } catch (err) {
    const status = extractStatusCode(err);
    const msg = redactSecrets(err instanceof Error ? err.message : String(err));
    return {
      status: status ? `http_${status}: ${msg.slice(0, 140)}` : msg.slice(0, 180),
      model,
      latencyMs: Date.now() - startedAt,
    };
  }
}
