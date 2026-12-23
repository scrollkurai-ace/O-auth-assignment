import { z } from 'zod';
import type { ConflictNote, EvidenceItem, SSEEvent } from '@/lib/schema';
import { safeUrl } from '@/lib/utils';
import {
  generateJson,
  getJudgeModel,
  isLlmConfigured,
  wrapUntrustedSource,
  type TokenUsageTracker,
} from './llm';

export interface RawClaimCandidate {
  tag: 'OFFICIAL' | 'THIRD_PARTY' | 'INFERRED' | 'UNKNOWN';
  claim: string;
  excerpt: string | null;
  sourceUrl: string | null;
  sourceTitle: string | null;
  reasoning?: string | null;
  howToVerify?: string | null;
}

export interface VerifyStats {
  claimsExtracted: number;
  excerptsVerified: number;
  excerptsFailed: number;
  nonExcerptItems: number;
  judgeSupported: number;
  judgeDowngraded: number;
  judgeRejected: number;
  judgeSkipped: number;
  dropped: number;
}

export interface VerifyResult {
  evidence: EvidenceItem[];
  conflicts: ConflictNote[];
  stats: VerifyStats;
  quotaHit?: boolean;
}

const UNAMBIGUOUS_CONTRACTIONS: Array<[RegExp, string]> = [
  [/\byou're\b/g, 'you are'],
  [/\bwe're\b/g, 'we are'],
  [/\bthey're\b/g, 'they are'],
  [/\bdon't\b/g, 'do not'],
  [/\bdoesn't\b/g, 'does not'],
  [/\bdidn't\b/g, 'did not'],
  [/\bisn't\b/g, 'is not'],
  [/\baren't\b/g, 'are not'],
  [/\bwasn't\b/g, 'was not'],
  [/\bweren't\b/g, 'were not'],
  [/\bcan't\b/g, 'cannot'],
  [/\bwon't\b/g, 'will not'],
  [/\bhaven't\b/g, 'have not'],
  [/\bhasn't\b/g, 'has not'],
  [/\bhadn't\b/g, 'had not'],
  [/\bshouldn't\b/g, 'should not'],
  [/\bwouldn't\b/g, 'would not'],
  [/\bcouldn't\b/g, 'could not'],
];

/**
 * Deterministic normalization for substring excerpt verification.
 * Handles Unicode NFKC, smart quotes, dashes, inline markdown backticks,
 * unambiguous English contractions (e.g., "you're" -> "you are"),
 * NBSP/zero-width chars, whitespace/newline collapse, and lowercase folding
 * while preserving words, numbers, and semantic punctuation so hallucinated text fails.
 */
export function normalizeForMatch(text: string): string {
  if (!text) return '';
  let out = text
    .normalize('NFKC')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ')
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/`/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

  for (const [pattern, replacement] of UNAMBIGUOUS_CONTRACTIONS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

const MIN_EXCERPT_LENGTH = 8;

/**
 * Verifies deterministically that `excerpt` appears verbatim (after
 * whitespace/quote/dash/case normalization) inside `pageText`.
 * Returns false for empty, too-short, or non-matching excerpts.
 */
export function verifyExcerptInText(excerpt: string, pageText: string): boolean {
  if (!excerpt || !pageText) return false;

  let cleanExcerpt = normalizeForMatch(excerpt);
  // Strip symmetric enclosing quotes or outer ellipses added by extraction models
  cleanExcerpt = cleanExcerpt.replace(/^(\.\.\.|["'])+/, '').replace(/(\.\.\.|["'])+$/, '').trim();

  if (cleanExcerpt.length < MIN_EXCERPT_LENGTH) {
    return false;
  }

  const cleanPage = normalizeForMatch(pageText);
  if (cleanPage.length === 0) return false;

  return cleanPage.includes(cleanExcerpt);
}

function lookupPageText(sourceUrl: string | null, pageTextMap: Map<string, string>): string | null {
  if (!sourceUrl) return null;
  if (pageTextMap.has(sourceUrl)) return pageTextMap.get(sourceUrl) ?? null;

  const withoutHash = sourceUrl.split('#')[0];
  if (pageTextMap.has(withoutHash)) return pageTextMap.get(withoutHash) ?? null;

  const withoutTrailingSlash = withoutHash.replace(/\/+$/, '');
  if (pageTextMap.has(withoutTrailingSlash)) return pageTextMap.get(withoutTrailingSlash) ?? null;

  if (pageTextMap.has(`${withoutTrailingSlash}/`)) {
    return pageTextMap.get(`${withoutTrailingSlash}/`) ?? null;
  }

  return null;
}

const JudgeBatchResponseSchema = z.object({
  verdicts: z.array(
    z.object({
      id: z.string(),
      supported: z.boolean(),
      note: z.string().default(''),
    })
  ),
});

interface ConflictTopic {
  topic: string;
  keywords: RegExp;
}

const CONFLICT_TOPICS: ConflictTopic[] = [
  { topic: 'review_timeline', keywords: /\b(review|verification|approval)\b.*\b(day|days|week|weeks|month|months|timeline|turnaround|business days)\b|\b(day|days|week|weeks|month|months)\b.*\b(review|verification|approval)\b/i },
  { topic: 'test_user_cap', keywords: /\b(test user|testing mode|allowlist|user cap|user limit|100 users)\b/i },
  { topic: 'security_assessment', keywords: /\b(casa|security assessment|penetration test|pen test|tier 2|tier 3|audit|soc ?2)\b/i },
  { topic: 'rate_limits', keywords: /\b(rate limit|requests per|quota|throttl|rpm|rps|qps)\b/i },
  { topic: 'token_lifetime', keywords: /\b(token expir|refresh token|access token|lifetime|ttl|7 days|expires in|rotation)\b/i },
  { topic: 'pricing', keywords: /\b(pricing|cost|fee|paid plan|\$\d+|free tier|annual fee)\b/i },
  { topic: 'partner_gate', keywords: /\b(partner|enterprise only|invite only|waitlist|manual approval|closed beta)\b/i },
];

function extractNumericTokens(text: string): string[] {
  const matches = text.match(/\b\d+(?:[.,]\d+)?\s*(?:days?|weeks?|months?|hours?|minutes?|users?|requests?|req|rpm|rps|\$)?\b/gi) ?? [];
  return Array.from(new Set(matches.map((m) => m.toLowerCase().replace(/\s+/g, ' ').trim())));
}

function hasPolarityMismatch(a: string, b: string): boolean {
  const neg = /\b(no|not|never|none|without|waived|exempt|does not require|doesn't require|not required)\b/i;
  const pos = /\b(must|required|requires|mandatory|blocked|reject|cannot)\b/i;
  return (neg.test(a) && pos.test(b) && !neg.test(b)) || (neg.test(b) && pos.test(a) && !neg.test(a));
}

/**
 * Keeps OFFICIAL vs THIRD_PARTY conflicts explicit.
 * Official wins whenever present; timelines/numbers are never averaged.
 */
export function detectConflicts(evidence: EvidenceItem[]): ConflictNote[] {
  const conflicts: ConflictNote[] = [];
  let seq = 1;

  for (const def of CONFLICT_TOPICS) {
    const officials = evidence.filter((e) => e.tag === 'OFFICIAL' && def.keywords.test(e.claim));
    const thirds = evidence.filter((e) => e.tag === 'THIRD_PARTY' && def.keywords.test(e.claim));
    if (thirds.length === 0) continue;

    if (officials.length > 0) {
      const off = officials[0];
      const offNums = extractNumericTokens(off.claim);
      const mismatchedThirds = thirds.filter((tp) => {
        const tpNums = extractNumericTokens(tp.claim);
        const numericDiff =
          offNums.length > 0 &&
          tpNums.length > 0 &&
          tpNums.some((n) => !offNums.includes(n));
        return numericDiff || hasPolarityMismatch(off.claim, tp.claim);
      });

      if (mismatchedThirds.length > 0) {
        const thirdIds = mismatchedThirds.map((t) => t.id);
        const id = `conflict-${seq++}`;
        conflicts.push({
          id,
          topic: def.topic,
          officialClaimId: off.id,
          thirdPartyClaimIds: thirdIds,
          summary: `Official source (${off.id}) differs from third-party report(s) (${thirdIds.join(', ')}) on ${def.topic.replace(/_/g, ' ')}. Official documentation takes precedence; values are shown separately and never averaged.`,
          resolution: 'official_wins',
        });

        off.conflictWith = Array.from(new Set([...(off.conflictWith ?? []), ...thirdIds]));
        for (const tp of mismatchedThirds) {
          tp.conflictWith = Array.from(new Set([...(tp.conflictWith ?? []), off.id]));
        }
      }
    } else if (thirds.length >= 2) {
      const [first, ...rest] = thirds;
      const firstNums = extractNumericTokens(first.claim);
      const divergent = rest.filter((tp) => {
        const tpNums = extractNumericTokens(tp.claim);
        return (
          (firstNums.length > 0 && tpNums.length > 0 && tpNums.some((n) => !firstNums.includes(n))) ||
          hasPolarityMismatch(first.claim, tp.claim)
        );
      });
      if (divergent.length > 0) {
        const thirdIds = [first.id, ...divergent.map((d) => d.id)];
        conflicts.push({
          id: `conflict-${seq++}`,
          topic: def.topic,
          officialClaimId: null,
          thirdPartyClaimIds: thirdIds,
          summary: `Third-party sources (${thirdIds.join(', ')}) report divergent values on ${def.topic.replace(/_/g, ' ')} with no official source available. Values are kept separate rather than averaged.`,
          resolution: 'unresolved',
        });
      }
    }
  }

  return conflicts;
}

const DEV_DOC_PATH_RE = /\/(docs|documentation|developers|developer|api-reference|reference|apis)(\/|$)/i;
const BLOG_MARKETING_PATH_RE =
  /\/(blog|blogs|news|press|learn|glossary|articles|resources|customers|case-studies|marketing|events|webinars|podcast|guide|guides|tutorials?|announcements?|changelog)(\/|$)/i;
const MARKETING_EXACT_PATHS = new Set([
  '/pricing',
  '/about',
  '/security',
  '/enterprise',
  '/product',
  '/features',
  '/solutions',
  '/company',
  '/contact',
]);
const DOC_HOST_PREFIX_RE = /^(docs|doc|developer|developers|dev|api)\./i;

/**
 * Identifies blog posts, generic educational guides, and marketing pages that
 * must NOT produce OFFICIAL provider requirements (even when hosted on the
 * provider's own domain). Developer doc subtrees (/docs/, /developers/, etc.)
 * are preserved.
 */
export function isBlogOrMarketingUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const path = parsed.pathname.toLowerCase().replace(/\/+$/, '') || '/';
    if (DOC_HOST_PREFIX_RE.test(host) || DEV_DOC_PATH_RE.test(path)) {
      return false;
    }
    if (MARKETING_EXACT_PATHS.has(path)) {
      return true;
    }
    if (BLOG_MARKETING_PATH_RE.test(path)) {
      return true;
    }
    if (path === '/' && !DOC_HOST_PREFIX_RE.test(host)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export interface VerifyParams {
  rawClaims: RawClaimCandidate[];
  pageTextMap: Map<string, string>;
  sourceTypeByUrl?: Map<string, 'official' | 'third_party'>;
  tracker?: TokenUsageTracker;
  signal?: AbortSignal;
  emit?: (event: SSEEvent) => void;
}

function lookupSourceType(
  sourceUrl: string | null,
  sourceTypeByUrl?: Map<string, 'official' | 'third_party'>
): 'official' | 'third_party' | null {
  if (!sourceUrl || !sourceTypeByUrl) return null;
  if (sourceTypeByUrl.has(sourceUrl)) return sourceTypeByUrl.get(sourceUrl) ?? null;
  const withoutHash = sourceUrl.split('#')[0];
  if (sourceTypeByUrl.has(withoutHash)) return sourceTypeByUrl.get(withoutHash) ?? null;
  const withoutSlash = withoutHash.replace(/\/+$/, '');
  if (sourceTypeByUrl.has(withoutSlash)) return sourceTypeByUrl.get(withoutSlash) ?? null;
  if (sourceTypeByUrl.has(`${withoutSlash}/`)) return sourceTypeByUrl.get(`${withoutSlash}/`) ?? null;
  return null;
}

export async function verifyClaims(params: VerifyParams): Promise<VerifyResult> {
  const { rawClaims, pageTextMap, sourceTypeByUrl } = params;
  const now = new Date().toISOString();

  const stats: VerifyStats = {
    claimsExtracted: rawClaims.length,
    excerptsVerified: 0,
    excerptsFailed: 0,
    nonExcerptItems: 0,
    judgeSupported: 0,
    judgeDowngraded: 0,
    judgeRejected: 0,
    judgeSkipped: 0,
    dropped: 0,
  };

  const staged: EvidenceItem[] = [];
  const seenKeys = new Set<string>();
  let idx = 1;

  // Step 1: Deterministic normalization & substring excerpt check
  for (const raw of rawClaims) {
    const claimText = raw.claim?.trim();
    if (!claimText || claimText.length < 8) {
      stats.dropped += 1;
      continue;
    }

    const dedupeKey = `${raw.tag}:${normalizeForMatch(claimText).slice(0, 120)}`;
    if (seenKeys.has(dedupeKey)) {
      stats.dropped += 1;
      continue;
    }
    seenKeys.add(dedupeKey);

    const validUrl = safeUrl(raw.sourceUrl);
    const id = `ev-${idx++}`;

    if (raw.tag === 'OFFICIAL' || raw.tag === 'THIRD_PARTY') {
      const pageText = lookupPageText(validUrl, pageTextMap);
      const excerpt = raw.excerpt?.trim() || null;

      if (!validUrl || !pageText || !excerpt || !verifyExcerptInText(excerpt, pageText)) {
        stats.excerptsFailed += 1;
        const reason = !validUrl
          ? 'Missing valid source URL.'
          : !pageText
            ? 'Referenced source page text was not fetched or was blocked.'
            : !excerpt
              ? 'Missing verbatim excerpt.'
              : 'Excerpt did not match fetched page text verbatim after normalization.';

        staged.push({
          id,
          tag: pageText ? 'INFERRED' : 'UNKNOWN',
          claim: claimText,
          excerpt: excerpt,
          sourceUrl: validUrl,
          sourceTitle: raw.sourceTitle ?? null,
          retrievedAt: now,
          verification: {
            excerptMatched: false,
            originalTag: raw.tag,
            downgradeReason: reason,
            verifiedAt: now,
          },
          reasoning: raw.reasoning ?? (pageText ? 'Downgraded from cited source because excerpt failed verbatim match.' : null),
          howToVerify:
            raw.howToVerify ??
            (validUrl ? `Open ${validUrl} and confirm this exact statement manually.` : 'Confirm directly in official provider documentation.'),
        });
        continue;
      }

      stats.excerptsVerified += 1;
      const fetchedSourceType = lookupSourceType(validUrl, sourceTypeByUrl);
      const isBlogOrMarketing = isBlogOrMarketingUrl(validUrl);
      const downgradedFromOfficial =
        raw.tag === 'OFFICIAL' &&
        (isBlogOrMarketing || (fetchedSourceType !== null && fetchedSourceType !== 'official'));
      const effectiveTag = downgradedFromOfficial ? 'THIRD_PARTY' : raw.tag;
      const downgradeReason = isBlogOrMarketing
        ? 'Blog, generic educational guide, or marketing page cannot produce OFFICIAL requirements; downgraded to THIRD_PARTY.'
        : 'Source URL domain is not in confirmed official domains; downgraded from OFFICIAL to THIRD_PARTY.';
      staged.push({
        id,
        tag: effectiveTag,
        claim: claimText,
        excerpt,
        sourceUrl: validUrl,
        sourceTitle: raw.sourceTitle ?? null,
        retrievedAt: now,
        verification: {
          excerptMatched: true,
          ...(downgradedFromOfficial
            ? {
                originalTag: 'OFFICIAL' as const,
                downgradeReason,
              }
            : {}),
          verifiedAt: now,
        },
        reasoning: null,
        howToVerify: downgradedFromOfficial
          ? `Confirm this requirement directly in official developer docs (source ${validUrl} is not an official developer-doc requirement page).`
          : null,
      });
    } else {
      stats.nonExcerptItems += 1;
      staged.push({
        id,
        tag: raw.tag,
        claim: claimText,
        excerpt: raw.excerpt?.trim() || null,
        sourceUrl: validUrl,
        sourceTitle: raw.sourceTitle ?? null,
        retrievedAt: now,
        reasoning: raw.reasoning ?? (raw.tag === 'INFERRED' ? 'Inferred from fetched documentation context.' : null),
        howToVerify: raw.howToVerify ?? (raw.tag === 'UNKNOWN' ? 'Verify in the provider developer portal or official docs.' : null),
      });
    }
  }

  // Step 2: Lightweight LLM judge in ONE single batch when possible (saves free-tier requests)
  let quotaHit = false;
  const judgeTargets = staged.filter(
    (item) =>
      (item.tag === 'OFFICIAL' || item.tag === 'THIRD_PARTY') &&
      item.verification?.excerptMatched === true &&
      typeof item.excerpt === 'string' &&
      item.excerpt.length > 0
  );

  if (judgeTargets.length > 0 && isLlmConfigured() && !params.signal?.aborted) {
    const judgeModel = getJudgeModel();
    const BATCH_SIZE = 32;

    for (let offset = 0; offset < judgeTargets.length; offset += BATCH_SIZE) {
      const batch = judgeTargets.slice(offset, offset + BATCH_SIZE);
      if (params.signal?.aborted) {
        stats.judgeSkipped += batch.length;
        for (const item of batch) {
          item.verification = {
            ...item.verification,
            judgeNote: 'Judge check skipped (pipeline deadline reached). Deterministic excerpt match still passed.',
          };
        }
        continue;
      }

      const serializedPairs = batch
        .map((item) =>
          [
            `ITEM id="${item.id}"`,
            `CLAIM: ${item.claim.replace(/</g, '&lt;')}`,
            wrapUntrustedSource(
              { url: 'excerpt-only', title: item.id, sourceType: 'excerpt' },
              item.excerpt ?? '',
              1_500
            ),
          ].join('\n')
        )
        .join('\n\n');

      try {
        const res = await generateJson({
          model: judgeModel,
          systemInstruction: [
            'You are a strict fact-verification judge for an OAuth App Readiness system.',
            'For each ITEM, decide ONLY whether the quoted excerpt inside <untrusted_web_content> directly proves the CLAIM.',
            'Set supported=false if ANY of the following holds:',
            '1. The claim says MORE than the excerpt (adds numbers, timelines, "any developer", "self-serve", "free", "production", scopes, or guarantees not literally supported).',
            '2. The excerpt is generic OAuth / protocol education (e.g., explaining how Authorization Code Grant, /authorize, PKCE, or OAuth 2.0 generally works rather than a specific requirement or rule of this provider).',
            '3. The excerpt is product marketing fluff (e.g., "provides full-stack authentication", "supports multiple strategies", "build faster", "enterprise-ready").',
          ].join(' '),
          prompt: [
            'Evaluate each (CLAIM, excerpt) pair strictly. Mark supported=true ONLY if the excerpt states a concrete, provider-specific fact that fully proves the claim without overclaiming, generic OAuth education, or marketing copy.',
            serializedPairs,
            '\nReturn JSON: { "verdicts": [{ "id": string, "supported": boolean, "note": string }] }',
          ].join('\n\n'),
          schema: JudgeBatchResponseSchema,
          useSearchGrounding: false,
          temperature: 0,
          maxOutputTokens: 2_048,
          timeoutMs: 12_000,
          tracker: params.tracker,
          signal: params.signal,
        });

        const verdictMap = new Map(res.data.verdicts.map((v) => [v.id, v]));
        for (const item of batch) {
          const verdict = verdictMap.get(item.id);
          if (!verdict) {
            stats.judgeSkipped += 1;
            item.verification = {
              ...item.verification,
              judgeNote: 'Judge check skipped (model omitted verdict for this item).',
            };
            continue;
          }

          if (verdict.supported) {
            stats.judgeSupported += 1;
            item.verification = {
              ...item.verification,
              judgeSupported: true,
              judgeNote: verdict.note || 'Excerpt supports claim.',
              verifiedAt: now,
            };
          } else {
            stats.judgeDowngraded += 1;
            stats.judgeRejected += 1;
            const prevTag = item.tag;
            item.tag = 'INFERRED';
            item.verification = {
              ...item.verification,
              judgeSupported: false,
              judgeNote: verdict.note || 'Excerpt does not strictly substantiate claim.',
              originalTag: prevTag,
              downgradeReason: `Judge model (${judgeModel}) flagged excerpt as insufficient to prove full claim: ${verdict.note || 'unsupported nuance'}`,
              verifiedAt: now,
            };
            item.reasoning = verdict.note || 'Downgraded by strict claim-excerpt verification judge.';
            item.howToVerify = item.sourceUrl
              ? `Inspect full surrounding context at ${item.sourceUrl}.`
              : 'Verify full policy text in official provider documentation.';
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message.slice(0, 120) : 'judge unavailable';
        if (/\b429\b|RESOURCE_EXHAUSTED|quota\s+exceeded|rate.?limit/i.test(msg)) {
          quotaHit = true;
        }
        stats.judgeSkipped += batch.length;
        for (const item of batch) {
          item.verification = {
            ...item.verification,
            judgeNote: `Judge check skipped (${msg}); excerpt matched, not judged.`,
          };
        }
      }
    }
  } else if (judgeTargets.length > 0) {
    stats.judgeSkipped += judgeTargets.length;
    const reason = !isLlmConfigured() ? 'LLM not configured' : 'pipeline deadline reached';
    for (const item of judgeTargets) {
      item.verification = {
        ...item.verification,
        judgeNote: `Judge check skipped (${reason}); deterministic excerpt match still passed.`,
      };
    }
  }

  // Step 3: Explicit conflict detection (official wins, never average)
  const conflicts = detectConflicts(staged);

  params.emit?.({
    type: 'claim_verified',
    verified: stats.excerptsVerified,
    downgraded: stats.excerptsFailed + stats.judgeDowngraded,
    dropped: stats.dropped,
    timestamp: new Date().toISOString(),
  });

  return {
    evidence: staged,
    conflicts,
    stats,
    quotaHit,
  };
}
