import { z } from 'zod';
import type { SafeFetchFn } from '@/lib/interfaces';
import {
  AuthTypeSchema,
  ClassifyResultSchema,
  type ClassifyResult,
  type EvidenceItem,
  type ResolveResult,
  type SSEEvent,
} from '@/lib/schema';
import { safeUrl } from '@/lib/utils';
import {
  extractHtmlTitle,
  generateJson,
  isLlmConfigured,
  isSearchGroundingEnabled,
  sanitizeUntrustedText,
  wrapUntrustedSource,
  type TokenUsageTracker,
} from './llm';
import { verifyExcerptInText } from './verify';

const LlmClassifySchema = z.object({
  authType: AuthTypeSchema,
  supportsOAuth2: z.boolean(),
  supportsOAuth1a: z.boolean(),
  supportsApiKey: z.boolean(),
  shortCircuit: z.boolean(),
  reason: z.string().min(1),
  evidence: z
    .array(
      z.object({
        tag: z.enum(['OFFICIAL', 'THIRD_PARTY', 'INFERRED', 'UNKNOWN']),
        claim: z.string().min(1),
        excerpt: z.string().nullable().default(null),
        sourceUrl: z.string().nullable().default(null),
        sourceTitle: z.string().nullable().default(null),
        howToVerify: z.string().nullable().default(null),
      })
    )
    .default([]),
});

export interface ClassifyParams {
  resolved: ResolveResult;
  safeFetch: SafeFetchFn;
  tracker?: TokenUsageTracker;
  signal?: AbortSignal;
  emit?: (event: SSEEvent) => void;
}

export async function classifyApp(params: ClassifyParams): Promise<ClassifyResult> {
  const { resolved, safeFetch } = params;
  const now = new Date().toISOString();

  // Fetch up to 2 primary candidate docs pages quickly to ground classification
  const seedUrls = Array.from(
    new Set(
      [...resolved.apiDocsUrls, resolved.developerPortalUrl]
        .map((u) => safeUrl(u))
        .filter((u): u is string => Boolean(u))
    )
  ).slice(0, 2);

  const fetchedSnippets: Array<{ url: string; title: string; text: string }> = [];
  for (const targetUrl of seedUrls) {
    if (params.signal?.aborted) break;
    const res = await safeFetch(targetUrl, { timeoutMs: 6_000, maxBytes: 300_000 });
    if (res.ok && res.text && (res.contentType.includes('html') || res.contentType.includes('text') || res.contentType.includes('json'))) {
      const title = extractHtmlTitle(res.text) ?? new URL(res.finalUrl || targetUrl).hostname;
      const clean = sanitizeUntrustedText(res.text, 10_000);
      if (clean.length >= 120) {
        fetchedSnippets.push({ url: res.finalUrl || targetUrl, title, text: clean });
      }
    }
  }

  if (!isLlmConfigured()) {
    const fallbackEvidence: EvidenceItem[] = [
      {
        id: 'ev-classify-no-llm',
        tag: 'UNKNOWN',
        claim: `Authentication model for ${resolved.canonicalName} could not be classified because GEMINI_API_KEY is not configured.`,
        excerpt: null,
        sourceUrl: seedUrls[0] ?? resolved.websiteUrl,
        sourceTitle: resolved.canonicalName,
        retrievedAt: now,
        reasoning: null,
        howToVerify: `Open ${seedUrls[0] ?? resolved.websiteUrl ?? `${resolved.canonicalName} developer docs`} and confirm whether the API uses OAuth 2.0, OAuth 1.0a, API keys only, or partner-gated access.`,
      },
    ];
    return ClassifyResultSchema.parse({
      authType: 'unknown',
      supportsOAuth2: false,
      supportsOAuth1a: false,
      supportsApiKey: false,
      shortCircuit: false,
      reason: 'GEMINI_API_KEY is not configured; auth type left as unknown rather than guessing.',
      evidence: fallbackEvidence,
    });
  }

  const wrappedDocs = fetchedSnippets
    .map((s) => wrapUntrustedSource({ url: s.url, title: s.title, sourceType: 'official' }, s.text, 6_000))
    .join('\n\n');

  try {
    params.emit?.({
      type: 'stage_progress',
      stage: 'classify',
      message: `Classifying authentication model for ${resolved.canonicalName}...`,
      timestamp: new Date().toISOString(),
    });

    const llmRes = await generateJson({
      prompt: [
        `Classify the public API authentication mechanism for "${resolved.canonicalName}".`,
        `Official domains: ${resolved.officialDomains.join(', ') || 'unknown'}`,
        `Known URLs: ${seedUrls.join(', ') || 'none'}`,
        wrappedDocs
          ? `\nFetched documentation excerpts:\n${wrappedDocs}`
          : '\nNo documentation page text was fetched yet; use Google Search grounding to check official developer docs.',
        `\nClassification rules:`,
        `- "oauth2": ONLY when fetched official docs or discovery probes show actual OAuth 2.0/2.1 authorization & token endpoints or explicit third-party OAuth app registration (e.g., authorization_code flow, client_id/redirect_uri, RFC 8414/OIDC discovery). Do NOT classify as "oauth2" from generic "authentication", "Bearer token", or API-key mentions alone.`,
        `- "oauth1a": Only supports OAuth 1.0a (no OAuth 2.0).`,
        `- "api_key_only": Public API exists, uses API keys / server tokens / bearer tokens only: NO OAuth authorization/token endpoints or OAuth app registration for delegated user auth.`,
        `- "partner_only": Public self-serve API access does NOT exist; requires sales/partner contract approval before getting API or OAuth access.`,
        `- "no_public_api": No documented public API for external developers.`,
        `- "unknown": Insufficient evidence: never guess!`,
        `- Set shortCircuit=true ONLY when authType is "api_key_only", "no_public_api", or "partner_only".`,
        `- IMPORTANT: For apps that have BOTH self-serve OAuth products AND gated products (e.g., LinkedIn), classify as "oauth2" with shortCircuit=false so research maps both tiers honestly!`,
        `- Provide 1-2 evidence items. Only mark tag="OFFICIAL" if you copy a verbatim excerpt directly from the fetched text above (or leave tag="INFERRED"/"UNKNOWN" with howToVerify if not present verbatim).`,
        `Output JSON shape:`,
        `{`,
        `  "authType": "oauth2" | "oauth1a" | "api_key_only" | "no_public_api" | "partner_only" | "unknown",`,
        `  "supportsOAuth2": boolean,`,
        `  "supportsOAuth1a": boolean,`,
        `  "supportsApiKey": boolean,`,
        `  "shortCircuit": boolean,`,
        `  "reason": string,`,
        `  "evidence": [{ "tag": "OFFICIAL"|"THIRD_PARTY"|"INFERRED"|"UNKNOWN", "claim": string, "excerpt": string|null, "sourceUrl": string|null, "sourceTitle": string|null, "howToVerify": string|null }]`,
        `}`,
      ].join('\n'),
      useSearchGrounding: fetchedSnippets.length === 0 && isSearchGroundingEnabled(),
      schema: LlmClassifySchema,
      timeoutMs: 15_000,
      temperature: 0,
      tracker: params.tracker,
      signal: params.signal,
    });

    const data = llmRes.data;
    const isShortCircuitType =
      data.authType === 'api_key_only' ||
      data.authType === 'no_public_api' ||
      data.authType === 'partner_only';

    // Deterministically verify any OFFICIAL/THIRD_PARTY excerpts against fetchedSnippets
    const evidence: EvidenceItem[] = data.evidence.map((ev, idx) => {
      const cleanedUrl = safeUrl(ev.sourceUrl) ?? (seedUrls[0] || resolved.websiteUrl);
      const matchingSnippet = fetchedSnippets.find(
        (s) => s.url === cleanedUrl || (cleanedUrl && s.url.startsWith(cleanedUrl.split('#')[0]))
      );
      if (ev.tag === 'OFFICIAL' || ev.tag === 'THIRD_PARTY') {
        const matched = Boolean(
          ev.excerpt && matchingSnippet && verifyExcerptInText(ev.excerpt, matchingSnippet.text)
        );
        if (!matched) {
          return {
            id: `ev-classify-${idx + 1}`,
            tag: matchingSnippet ? 'INFERRED' : 'UNKNOWN',
            claim: ev.claim,
            excerpt: ev.excerpt,
            sourceUrl: cleanedUrl,
            sourceTitle: ev.sourceTitle ?? matchingSnippet?.title ?? resolved.canonicalName,
            retrievedAt: now,
            verification: {
              excerptMatched: false,
              originalTag: ev.tag,
              downgradeReason: matchingSnippet
                ? 'Classification excerpt did not match fetched snippet verbatim.'
                : 'Source text was not directly fetched during classification.',
              verifiedAt: now,
            },
            reasoning: 'Initial classification signal; will be verified during full research.',
            howToVerify: ev.howToVerify ?? (cleanedUrl ? `Verify auth type directly at ${cleanedUrl}` : 'Check official developer documentation.'),
          };
        }
        return {
          id: `ev-classify-${idx + 1}`,
          tag: ev.tag,
          claim: ev.claim,
          excerpt: ev.excerpt,
          sourceUrl: cleanedUrl,
          sourceTitle: ev.sourceTitle ?? matchingSnippet?.title ?? resolved.canonicalName,
          retrievedAt: now,
          verification: {
            excerptMatched: true,
            verifiedAt: now,
          },
          reasoning: null,
          howToVerify: null,
        };
      }

      return {
        id: `ev-classify-${idx + 1}`,
        tag: ev.tag,
        claim: ev.claim,
        excerpt: ev.excerpt,
        sourceUrl: cleanedUrl,
        sourceTitle: ev.sourceTitle ?? resolved.canonicalName,
        retrievedAt: now,
        reasoning: ev.tag === 'INFERRED' ? data.reason : null,
        howToVerify: ev.howToVerify ?? 'Verify authentication scheme in official API docs.',
      };
    });

    if (evidence.length === 0) {
      evidence.push({
        id: 'ev-classify-1',
        tag: 'UNKNOWN',
        claim: data.reason,
        excerpt: null,
        sourceUrl: seedUrls[0] ?? resolved.websiteUrl,
        sourceTitle: resolved.canonicalName,
        retrievedAt: now,
        reasoning: null,
        howToVerify: 'Confirm authentication options in the provider developer documentation.',
      });
    }

    return ClassifyResultSchema.parse({
      authType: data.authType,
      supportsOAuth2: data.supportsOAuth2,
      supportsOAuth1a: data.supportsOAuth1a,
      supportsApiKey: data.supportsApiKey,
      shortCircuit: isShortCircuitType ? true : false,
      reason: data.reason,
      evidence,
    });
  } catch (err) {
    return ClassifyResultSchema.parse({
      authType: 'unknown',
      supportsOAuth2: false,
      supportsOAuth1a: false,
      supportsApiKey: false,
      shortCircuit: false,
      reason: `Classification fallback due to error: ${err instanceof Error ? err.message.slice(0, 140) : 'unknown error'}`,
      evidence: [
        {
          id: 'ev-classify-err',
          tag: 'UNKNOWN',
          claim: `Could not complete automated auth classification for ${resolved.canonicalName}.`,
          excerpt: null,
          sourceUrl: seedUrls[0] ?? resolved.websiteUrl,
          sourceTitle: resolved.canonicalName,
          retrievedAt: now,
          reasoning: null,
          howToVerify: 'Inspect official developer docs to confirm whether OAuth 2.0 is supported.',
        },
      ],
    });
  }
}
