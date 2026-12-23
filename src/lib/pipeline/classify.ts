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
  sanitizeUntrustedText,
  wrapUntrustedSource,
  type TokenUsageTracker,
} from './llm';
import { MAX_DOC_FETCH_BYTES, isOfficialUrl } from './research';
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
  prefetchedSnippets?: Array<{ url: string; title: string; text: string }>;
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

  const fetchedSnippets: Array<{ url: string; title: string; text: string }> = params.prefetchedSnippets
    ? [...params.prefetchedSnippets.slice(0, 3)]
    : [];

  if (!params.prefetchedSnippets) {
    for (const targetUrl of seedUrls) {
      if (params.signal?.aborted) break;
      const res = await safeFetch(targetUrl, { timeoutMs: 8_000, maxBytes: MAX_DOC_FETCH_BYTES });
      if (
        res.ok &&
        res.text &&
        (res.contentType.includes('html') ||
          res.contentType.includes('text') ||
          res.contentType.includes('json'))
      ) {
        const finalUrl = safeUrl(res.finalUrl) ?? targetUrl;
        const title = extractHtmlTitle(res.text) ?? new URL(finalUrl).hostname;
        const clean = sanitizeUntrustedText(res.text, 10_000);
        if (clean.length >= 120) {
          fetchedSnippets.push({ url: finalUrl, title, text: clean });
        }
      }
    }
  }

  // Step 3 rule: Auth type is ALWAYS Unknown unless a fetched source supports it!
  if (fetchedSnippets.length === 0) {
    return ClassifyResultSchema.parse({
      authType: 'unknown',
      supportsOAuth2: false,
      supportsOAuth1a: false,
      supportsApiKey: false,
      shortCircuit: false,
      reason:
        'No readable official documentation page was fetched during classification; auth type left as unknown rather than guessing.',
      evidence: [
        {
          id: 'ev-classify-no-source',
          tag: 'UNKNOWN',
          claim: `Authentication mechanism for ${resolved.canonicalName} is unknown because no source documentation page was fetched.`,
          excerpt: null,
          sourceUrl: seedUrls[0] ?? null,
          sourceTitle: resolved.canonicalName,
          retrievedAt: now,
          reasoning: null,
          howToVerify: `Fetch official developer documentation for ${resolved.canonicalName} to confirm OAuth 2.0, OAuth 1.0a, API key, or partner-gated auth.`,
        },
      ],
    });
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
      useSearchGrounding: false,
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
        const domainOfficial = isOfficialUrl(cleanedUrl ?? '', resolved.officialDomains);
        const effectiveTag = ev.tag === 'OFFICIAL' && !domainOfficial ? 'THIRD_PARTY' : ev.tag;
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
          tag: effectiveTag,
          claim: ev.claim,
          excerpt: ev.excerpt,
          sourceUrl: cleanedUrl,
          sourceTitle: ev.sourceTitle ?? matchingSnippet?.title ?? resolved.canonicalName,
          retrievedAt: now,
          verification: {
            excerptMatched: true,
            ...(effectiveTag !== ev.tag
              ? {
                  originalTag: ev.tag,
                  downgradeReason: 'Source URL domain is not in confirmed official domains; downgraded to THIRD_PARTY.',
                }
              : {}),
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

    // Require at least one verbatim-matched OFFICIAL excerpt on a confirmed official domain
    const officialVerified = evidence.filter(
      (e) => e.tag === 'OFFICIAL' && e.verification?.excerptMatched === true
    );
    const hasVerifiedOfficialSource = officialVerified.length > 0;

    // api_key_only MUST have an excerpt explicitly supporting API-key/token authentication;
    // failing to find OAuth is NOT proof of api_key_only!
    const apiKeyProofRe =
      /\b(api[- ]?keys?\s+only|only\s+(?:supports?|uses?|accepts?)\s+(?:an?\s+)?(?:api[- ]?keys?|bearer\s+tokens?|server\s+tokens?)|does\s+not\s+support\s+oauth|no\s+oauth|authenticate(?:s|d)?\s+(?:api\s+)?requests?\s+(?:with|using)\s+(?:an?\s+)?(?:api[- ]?key|secret\s+key|bearer\s+token|server\s+token)|uses?\s+(?:an?\s+)?api[- ]?key\s+to\s+authenticate|x-api-key)\b/i;
    const oauthSignalRe =
      /\b(oauth\s*2(?:\.0|\.1)?|authorization_code|authorization\s+endpoint|token\s+endpoint|pkce|redirect_uri|dynamic\s+client\s+registration)\b/i;
    const hasExplicitApiKeyOnlyExcerpt = officialVerified.some((e) =>
      apiKeyProofRe.test(`${e.claim} ${e.excerpt ?? ''}`)
    );
    const snippetsMentionOAuth = fetchedSnippets.some((s) => oauthSignalRe.test(s.text));

    let finalAuthType = hasVerifiedOfficialSource ? data.authType : 'unknown';
    let finalReason = hasVerifiedOfficialSource
      ? data.reason
      : `Auth type left as unknown: fetched source excerpt did not pass official-domain verbatim verification. (Model candidate was ${data.authType}.)`;

    if (finalAuthType === 'api_key_only') {
      if (!hasExplicitApiKeyOnlyExcerpt) {
        finalAuthType = 'unknown';
        finalReason =
          'Auth type left as unknown: failing to find OAuth is not proof of api_key_only, and no verified official excerpt explicitly confirmed API-key-only authentication.';
      } else if (snippetsMentionOAuth) {
        finalAuthType = 'unknown';
        finalReason =
          'Auth type left as unknown: fetched official docs mention both API-key authentication and OAuth/PKCE flows; conflicting signals require full OAuth research.';
      }
    }

    const finalShortCircuit = finalAuthType !== 'unknown' && hasVerifiedOfficialSource && isShortCircuitType;

    return ClassifyResultSchema.parse({
      authType: finalAuthType,
      supportsOAuth2: finalAuthType !== 'unknown' ? data.supportsOAuth2 : false,
      supportsOAuth1a: finalAuthType !== 'unknown' ? data.supportsOAuth1a : false,
      supportsApiKey: finalAuthType !== 'unknown' ? data.supportsApiKey : false,
      shortCircuit: finalShortCircuit,
      reason: finalReason,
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
