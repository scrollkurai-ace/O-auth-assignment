import { z } from 'zod';
import { redactSecrets } from './security/redact';

export const GROQ_CHAT_COMPLETIONS_URL = 'https://api.groq.com/openai/v1/chat/completions';
export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_GEMINI_JUDGE_MODEL = 'gemini-3.5-flash-lite';
export const DEFAULT_GROQ_MODEL = 'llama-3.3-70b-versatile';
export const DEFAULT_GEMINI_TIMEOUT_MS = 15_000;
export const DEFAULT_GROQ_TIMEOUT_MS = 20_000;

export function extractHttpStatus(err: unknown): number | null {
  if (!err || typeof err !== 'object') return null;
  const rec = err as Record<string, unknown>;
  for (const key of ['status', 'statusCode', 'code']) {
    const val = rec[key];
    if (typeof val === 'number' && val >= 100 && val < 600) return val;
    if (typeof val === 'string' && /^\d{3}$/.test(val)) return Number.parseInt(val, 10);
  }
  const msg = err instanceof Error ? err.message : String(err);
  const match = msg.match(/\b(429|500|502|503|504)\b/);
  if (match) return Number.parseInt(match[1], 10);
  return null;
}

export function isTransientLlmStatus(status: number | null): boolean {
  return status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

export function isTransientLlmError(err: unknown, timedOut = false): boolean {
  if (timedOut) return true;
  if (isTransientLlmStatus(extractHttpStatus(err))) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /\b(429|500|502|503|504)\b|RESOURCE_EXHAUSTED|quota|rate.?limit|overloaded|unavailable|timed?\s*out/i.test(
    msg
  );
}

/**
 * Parses an HTTP Retry-After header value (seconds or HTTP date) into milliseconds,
 * capped safely so retries never exceed the pipeline time budget.
 */
export function parseRetryAfterMs(raw: unknown, maxMs = 8_000): number | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) {
    return Math.min(maxMs, Math.round(raw * 1000));
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
      return Math.min(maxMs, Math.round(Number.parseFloat(trimmed) * 1000));
    }
    const parsedDate = Date.parse(trimmed);
    if (!Number.isNaN(parsedDate)) {
      const delta = parsedDate - Date.now();
      return delta > 0 ? Math.min(maxMs, delta) : 0;
    }
  }
  return null;
}

export function extractRetryAfterFromError(err: unknown, maxMs = 8_000): number | null {
  if (!err || typeof err !== 'object') return null;
  const rec = err as Record<string, unknown>;
  if ('retryAfterMs' in rec && typeof rec.retryAfterMs === 'number') {
    return Math.min(maxMs, Math.max(0, rec.retryAfterMs));
  }
  if ('retryAfter' in rec) {
    const parsed = parseRetryAfterMs(rec.retryAfter, maxMs);
    if (parsed !== null) return parsed;
  }
  const headers = rec.headers as Record<string, unknown> | Headers | undefined;
  if (headers) {
    if (typeof (headers as Headers).get === 'function') {
      return parseRetryAfterMs((headers as Headers).get('retry-after'), maxMs);
    }
    const rawHeader =
      (headers as Record<string, unknown>)['retry-after'] ??
      (headers as Record<string, unknown>)['Retry-After'];
    return parseRetryAfterMs(rawHeader, maxMs);
  }
  return null;
}

export function computeBackoffMs(
  attempt: number,
  retryAfterMs: number | null,
  maxMs = 8_000
): number {
  if (retryAfterMs !== null && Number.isFinite(retryAfterMs) && retryAfterMs >= 0) {
    return Math.min(maxMs, retryAfterMs);
  }
  return Math.min(maxMs, 400 * Math.pow(2, attempt));
}

export function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export interface RetryOptions {
  maxRetries?: number;
  maxDelayMs?: number;
  signal?: AbortSignal;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/**
 * Retries transient HTTP 429/500/502/503/504 errors with exponential backoff,
 * honoring Retry-After when supplied and stopping immediately on AbortSignal.
 */
export async function withTransientRetry<T>(
  fn: (attempt: number) => Promise<T>,
  opts: RetryOptions = {}
): Promise<T> {
  const maxRetries = opts.maxRetries ?? 2;
  const maxDelayMs = opts.maxDelayMs ?? 8_000;
  const sleepFn = opts.sleep ?? sleepWithAbort;

  let lastErr: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      if (opts.signal?.aborted || attempt >= maxRetries || !isTransientLlmError(err)) {
        throw err;
      }
      const retryAfterMs = extractRetryAfterFromError(err, maxDelayMs);
      const delayMs = computeBackoffMs(attempt, retryAfterMs, maxDelayMs);
      await sleepFn(delayMs, opts.signal);
      if (opts.signal?.aborted) throw err;
    }
  }
  throw lastErr;
}

/**
 * Converts a Zod v4 schema to JSON Schema for Gemini `responseJsonSchema`.
 * Returns null if the schema cannot be converted cleanly.
 */
export function safeZodToJsonSchema(
  schema?: z.ZodType<unknown>
): Record<string, unknown> | null {
  if (!schema) return null;
  try {
    const generated = z.toJSONSchema(schema, { unrepresentable: 'any' });
    if (generated && typeof generated === 'object' && !Array.isArray(generated)) {
      return generated as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export function buildJsonRepairPrompt(
  validationError: string,
  invalidText: string,
  schema?: z.ZodType<unknown>
): string {
  const jsonSchema = safeZodToJsonSchema(schema);
  const schemaSection = jsonSchema
    ? `Target JSON Schema:\n${JSON.stringify(jsonSchema).slice(0, 3_000)}`
    : '';
  return [
    'Repair the following invalid JSON output so it strictly conforms to the requested schema.',
    `Validation error: ${redactSecrets(validationError).slice(0, 500)}`,
    schemaSection,
    'Invalid output:',
    redactSecrets(invalidText).slice(0, 6_000),
    '',
    'Return ONLY the repaired valid JSON object.',
  ]
    .filter(Boolean)
    .join('\n');
}

export function sanitizeProviderError(raw: string): string {
  return redactSecrets(raw)
    .replace(/\{"error"[\s\S]*$/g, '[provider error payload omitted]')
    .slice(0, 260);
}
