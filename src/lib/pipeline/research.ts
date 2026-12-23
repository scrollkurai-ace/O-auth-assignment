import { z } from 'zod';
import type { SafeFetchFn } from '@/lib/interfaces';
import type { ResolveResult, SSEEvent, UseCaseContext } from '@/lib/schema';
import { safeUrl } from '@/lib/utils';
import {
  extractHtmlTitle,
  generateJson,
  getGeminiApiKey,
  getGroqApiKey,
  getMaxPages,
  isLlmConfigured,
  sanitizeUntrustedText,
  selectRelevantPassages,
  wrapUntrustedSource,
  type TokenUsageTracker,
} from './llm';
import {
  MAX_SEARCHES_PER_APP,
  createAppSearchBudget,
  detectConfiguredSearchProvider,
  isQuotaErrorMessage,
  searchWeb,
  type SearchProviderName,
} from './search';
import { isBlogOrMarketingUrl, type RawClaimCandidate } from './verify';

export const MAX_DOC_FETCH_BYTES = 3 * 1024 * 1024; // 3 MB
export const GEMINI_EXTRACTION_CORPUS_CHARS = 42_000;
export const GROQ_EXTRACTION_CORPUS_CHARS = 9_600;
export const GROQ_EXTRACTION_BATCH_SIZE = 2;
export const GROQ_EXTRACTION_MAX_PAGES = 6;

export interface FetchedPage {
  url: string;
  finalUrl: string;
  title: string;
  sourceType: 'official' | 'third_party';
  normalizedText: string;
  retrievedAt: string;
  ok: boolean;
  statusCode: number | null;
  bytesRead: number;
  blockedReason: string | null;
}

export interface ResearchOutput {
  pages: FetchedPage[];
  blockedPages: FetchedPage[];
  rawClaims: RawClaimCandidate[];
  pageTextMap: Map<string, string>;
  sourceTypeByUrl?: Map<string, 'official' | 'third_party'>;
  pagesRead: number;
  pagesBlocked: number;
  discoveredDeveloperPortalUrl: string | null;
  searchQueriesUsed: string[];
  searchProvider?: SearchProviderName;
  searchGrounded?: boolean;
  tavilyCreditsUsed?: number;
  searchCacheHits?: number;
  quotaHit?: boolean;
  extractionFailed?: boolean;
  extractionError?: string | null;
  usedSeedFallback?: boolean;
  errors?: string[];
}

const MULTI_TENANT_SCOPED_DOCS: Array<{
  docHost: string;
  pathPrefixes: string[];
  providerDomains: string[];
}> = [
  {
    docHost: 'learn.microsoft.com',
    pathPrefixes: ['/en-us/linkedin/', '/linkedin/'],
    providerDomains: ['linkedin.com'],
  },
  {
    docHost: 'developers.facebook.com',
    pathPrefixes: ['/docs/instagram', '/documentation/instagram'],
    providerDomains: ['instagram.com'],
  },
  {
    docHost: 'developers.google.com',
    pathPrefixes: ['/workspace/gmail', '/gmail/', '/identity/'],
    providerDomains: ['google.com', 'mail.google.com'],
  },
];

const NON_EXCLUSIVE_DOC_HOSTS = new Set([
  'learn.microsoft.com',
  'docs.microsoft.com',
  'developers.facebook.com',
  'developers.google.com',
]);

export function isOfficialUrl(url: string, officialDomains: string[]): boolean {
  try {
    if (isBlogOrMarketingUrl(url)) {
      return false;
    }
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const pathname = parsed.pathname.toLowerCase();
    const cleanedDomains = officialDomains
      .map((d) => d.toLowerCase().replace(/^www\./, '').trim())
      .filter(Boolean);

    // Scoped multi-tenant official documentation hosts (never blanket-allow)
    for (const rule of MULTI_TENANT_SCOPED_DOCS) {
      if (host === rule.docHost) {
        const matchesProvider = cleanedDomains.some((d) =>
          rule.providerDomains.some((pd) => d === pd || d.endsWith(`.${pd}`))
        );
        if (matchesProvider && rule.pathPrefixes.some((p) => pathname.startsWith(p))) {
          return true;
        }
        return false;
      }
    }

    if (NON_EXCLUSIVE_DOC_HOSTS.has(host)) {
      return false;
    }

    return cleanedDomains.some((clean) => {
      if (NON_EXCLUSIVE_DOC_HOSTS.has(clean)) return false;
      return host === clean || host.endsWith(`.${clean}`);
    });
  } catch {
    return false;
  }
}

export function detectJsShellOrWall(
  rawHtml: string,
  extractedText: string,
  status: number | null,
  finalUrl: string
): string | null {
  if (status === 401) return 'HTTP 401 Unauthorized (login required)';
  if (status === 403) return 'HTTP 403 Forbidden (bot protection or access restricted)';
  if (status === 429) return 'HTTP 429 Rate Limited';
  if (status !== null && status >= 500) return `HTTP ${status} upstream server error`;
  if (status === 404) return 'HTTP 404 Not Found';

  try {
    const parsed = new URL(finalUrl);
    const pathLower = parsed.pathname.toLowerCase();
    const hostLower = parsed.hostname.toLowerCase();
    if (
      /^\/(login|signin|sign-in|log-in|sso|oauth\/authorize|account\/login)\b/.test(pathLower) ||
      hostLower.startsWith('login.') ||
      hostLower.startsWith('signin.')
    ) {
      return `Redirected to sign-in wall (${parsed.hostname}${parsed.pathname})`;
    }
  } catch {
    // ignore invalid finalUrl
  }

  const lowerHtml = rawHtml.slice(0, 15_000).toLowerCase();
  if (
    lowerHtml.includes('cf-browser-verification') ||
    lowerHtml.includes('just a moment...') ||
    lowerHtml.includes('attention required! | cloudflare') ||
    lowerHtml.includes('verify you are human') ||
    lowerHtml.includes('g-recaptcha') ||
    lowerHtml.includes('hcaptcha')
  ) {
    return 'Anti-bot or CAPTCHA challenge detected (stopped; not bypassed)';
  }

  const lowerText = extractedText.toLowerCase();
  if (
    extractedText.length < 180 &&
    (lowerText.includes('enable javascript') ||
      lowerText.includes('you need to enable javascript') ||
      lowerHtml.includes('id="__next"') ||
      lowerHtml.includes('id="root"') ||
      lowerHtml.includes('id="app"') ||
      (rawHtml.match(/<script\b/gi)?.length ?? 0) >= 3)
  ) {
    return 'JS-only SPA shell with insufficient server-rendered text';
  }

  if (extractedText.length < 80) {
    return 'Page returned negligible readable text';
  }

  return null;
}

function extractSameOriginDocLinks(rawHtml: string, baseUrl: string, limit = 4): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  let base: URL;
  try {
    base = new URL(baseUrl);
  } catch {
    return [];
  }

  const hrefRegex = /href=["']([^"'#]+)["']/gi;
  const docHintRegex = /(oauth|auth|authorization|scope|permission|review|verif|submit|marketplace|listing|rate.?limit|token|pricing|api)/i;
  let match: RegExpExecArray | null;
  while ((match = hrefRegex.exec(rawHtml)) !== null && found.length < limit) {
    const rawHref = match[1].trim();
    if (!rawHref || rawHref.startsWith('javascript:') || rawHref.startsWith('mailto:')) continue;
    try {
      const resolved = new URL(rawHref, base);
      if (resolved.protocol !== 'http:' && resolved.protocol !== 'https:') continue;
      if (resolved.hostname !== base.hostname) continue;
      if (!docHintRegex.test(resolved.pathname)) continue;
      if (/\.(png|jpg|jpeg|svg|gif|css|js|ico|woff2?|pdf|zip)$/i.test(resolved.pathname)) continue;
      const str = resolved.toString();
      if (str === baseUrl || seen.has(str)) continue;
      seen.add(str);
      found.push(str);
    } catch {
      // skip invalid href
    }
  }
  return found;
}

const UrlDiscoverySchema = z.object({
  officialUrls: z.array(z.string()).default([]),
  communityUrls: z.array(z.string()).default([]),
  developerPortalUrl: z.string().nullable().default(null),
  searchQueries: z.array(z.string()).default([]),
});

const ClaimExtractionSchema = z.object({
  claims: z.array(
    z.object({
      tag: z.enum(['OFFICIAL', 'THIRD_PARTY', 'INFERRED', 'UNKNOWN']),
      claim: z.string().min(1),
      excerpt: z.string().nullable().default(null),
      sourceUrl: z.string().nullable().default(null),
      sourceTitle: z.string().nullable().default(null),
      reasoning: z.string().nullable().default(null),
      howToVerify: z.string().nullable().default(null),
    })
  ),
  discoveredDeveloperPortalUrl: z.string().nullable().default(null),
});

export interface ResearchParams {
  resolved: ResolveResult;
  useCase: UseCaseContext;
  safeFetch: SafeFetchFn;
  tracker?: TokenUsageTracker;
  signal?: AbortSignal;
  emit?: (event: SSEEvent) => void;
  maxPagesOverride?: number;
  shortCircuitMode?: boolean;
}

export async function researchApp(params: ResearchParams): Promise<ResearchOutput> {
  const { resolved, useCase, safeFetch } = params;
  const maxPages = Math.min(getMaxPages(), params.maxPagesOverride ?? getMaxPages());
  const now = new Date().toISOString();

  const candidateUrls: Array<{ url: string; sourceType: 'official' | 'third_party' }> = [];
  const seenUrls = new Set<string>();
  const searchQueriesUsed: string[] = [];
  const errors: string[] = [];
  let discoveredDeveloperPortalUrl: string | null = safeUrl(resolved.developerPortalUrl);
  let searchProvider: SearchProviderName = detectConfiguredSearchProvider();
  let searchGrounded = false;
  let tavilyCreditsUsed = 0;
  let searchCacheHits = 0;
  let quotaHit = false;
  let usedSeedFallback = false;

  const pushCandidate = (raw: string | null | undefined, hintType?: 'official' | 'third_party') => {
    const valid = safeUrl(raw);
    if (!valid) return;
    const key = valid.split('#')[0];
    if (seenUrls.has(key)) return;
    seenUrls.add(key);
    const inferredType = isOfficialUrl(valid, resolved.officialDomains)
      ? 'official'
      : hintType === 'official'
        ? 'third_party'
        : hintType ?? 'third_party';
    candidateUrls.push({ url: valid, sourceType: inferredType });
  };

  // 1. Run decoupled web search FIRST (basic search, max 5 searches per app, cached)
  // Queries specifically target: (a) creating/registering an OAuth app,
  // (b) production access / app review, (c) scopes and limits.
  // Snippets are NEVER stored as evidence; we fetch pages and verify excerpts verbatim.
  if (!params.signal?.aborted) {
    const searchBudget = createAppSearchBudget(MAX_SEARCHES_PER_APP);
    const queries = params.shortCircuitMode
      ? [`${resolved.canonicalName} official developer docs API authentication`]
      : [
          `${resolved.canonicalName} developer docs create register OAuth app`,
          `${resolved.canonicalName} developer docs OAuth app review verification production access`,
          `${resolved.canonicalName} developer docs OAuth scopes rate limits token expiration`,
        ];

    for (let qi = 0; qi < queries.length; qi += 1) {
      if (params.signal?.aborted || !searchBudget.canSearch()) break;

      const q = queries[qi];
      params.emit?.({
        type: 'stage_progress',
        stage: 'research',
        message: `Searching official docs via ${searchProvider} (${qi + 1}/${queries.length}) for ${resolved.canonicalName}...`,
        timestamp: new Date().toISOString(),
      });

      const searchRes = await searchWeb(q, {
        maxResults: Math.min(maxPages, 5),
        budget: searchBudget,
        signal: params.signal,
        tracker: params.tracker,
      });
      searchProvider = searchRes.provider;
      if (searchRes.grounded) searchGrounded = true;
      searchQueriesUsed.push(...searchRes.queries);
      if (searchRes.quotaExceeded) {
        quotaHit = true;
      }
      if (searchRes.error) {
        errors.push(`Search (${searchRes.provider}): ${searchRes.error}`);
        params.emit?.({
          type: 'stage_progress',
          stage: 'research',
          message: searchRes.quotaExceeded
            ? `Search provider hit quota (${searchRes.provider}); stopping further searches.`
            : `Search unavailable (${searchRes.provider}); checking seed fallback URLs if available.`,
          timestamp: new Date().toISOString(),
        });
        break;
      }
      for (const hit of searchRes.hits) {
        const official = isOfficialUrl(hit.url, resolved.officialDomains);
        pushCandidate(hit.url, official ? 'official' : 'third_party');
        if (official && !discoveredDeveloperPortalUrl) {
          discoveredDeveloperPortalUrl = hit.url;
        }
      }
    }
    tavilyCreditsUsed = searchBudget.creditsUsed;
    searchCacheHits = searchBudget.cacheHits;
  }

  // 2. Fallback: only use seed/resolved docsHint URLs when search produced no/insufficient official URLs
  const officialFromSearch = candidateUrls.filter((c) => c.sourceType === 'official').length;
  if (officialFromSearch === 0) {
    const fallbackSeeds = Array.from(
      new Set([...resolved.apiDocsUrls, resolved.developerPortalUrl].filter((u): u is string => Boolean(u)))
    );
    if (fallbackSeeds.length > 0) {
      usedSeedFallback = true;
      for (const u of fallbackSeeds) {
        pushCandidate(u, isOfficialUrl(u, resolved.officialDomains) ? 'official' : 'third_party');
      }
    }
  }

  // Do NOT fall back to fetching a bare consumer homepage as "official developer docs"
  if (candidateUrls.length === 0) {
    errors.push(`No official developer documentation URLs discovered for ${resolved.canonicalName}.`);
  }

  // Sort: official developer docs first, then other official, then third_party (never blog/marketing as official)
  const docRank = (u: string): number => {
    try {
      const parsed = new URL(u);
      const host = parsed.hostname.toLowerCase();
      const p = parsed.pathname.toLowerCase();
      if (/(docs|doc|developer|developers|api)\./.test(host) || /\/(docs|documentation|developers|api-reference|reference)\//.test(p)) {
        return 0;
      }
      if (isBlogOrMarketingUrl(u)) return 2;
      return 1;
    } catch {
      return 2;
    }
  };
  const ordered = [
    ...candidateUrls
      .filter((c) => c.sourceType === 'official')
      .sort((a, b) => docRank(a.url) - docRank(b.url)),
    ...candidateUrls
      .filter((c) => c.sourceType === 'third_party')
      .sort((a, b) => docRank(a.url) - docRank(b.url)),
  ].slice(0, maxPages);

  const pages: FetchedPage[] = [];
  const blockedPages: FetchedPage[] = [];
  const pageTextMap = new Map<string, string>();
  const sourceTypeByUrl = new Map<string, 'official' | 'third_party'>();
  const extraLinksQueue: Array<{ url: string; sourceType: 'official' }> = [];

  const fetchOne = async (target: { url: string; sourceType: 'official' | 'third_party' }) => {
    if (params.signal?.aborted) return;
    const res = await safeFetch(target.url, { timeoutMs: 10_000, maxBytes: MAX_DOC_FETCH_BYTES });
    const finalUrl = safeUrl(res.finalUrl) ?? target.url;
    // Strictly re-verify final URL after redirects: ONLY confirmed official domains produce OFFICIAL
    const sourceType: 'official' | 'third_party' = isOfficialUrl(finalUrl, resolved.officialDomains)
      ? 'official'
      : 'third_party';
    const title = res.text ? extractHtmlTitle(res.text) ?? new URL(finalUrl).hostname : new URL(finalUrl).hostname;

    if (!res.ok) {
      const blockedReason = res.blockedReason || res.error || `HTTP ${res.status ?? 'error'}`;
      const blocked: FetchedPage = {
        url: target.url,
        finalUrl,
        title,
        sourceType,
        normalizedText: '',
        retrievedAt: now,
        ok: false,
        statusCode: res.status,
        bytesRead: res.bytesRead,
        blockedReason,
      };
      blockedPages.push(blocked);
      params.emit?.({
        type: 'source_fetched',
        url: finalUrl,
        title,
        sourceType,
        ok: false,
        note: blockedReason,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    const isTextLike =
      !res.contentType ||
      res.contentType.includes('text') ||
      res.contentType.includes('html') ||
      res.contentType.includes('json') ||
      res.contentType.includes('xml');

    if (!isTextLike) {
      const blockedReason = `Unsupported content-type: ${res.contentType}`;
      blockedPages.push({
        url: target.url,
        finalUrl,
        title,
        sourceType,
        normalizedText: '',
        retrievedAt: now,
        ok: false,
        statusCode: res.status,
        bytesRead: res.bytesRead,
        blockedReason,
      });
      params.emit?.({
        type: 'source_fetched',
        url: finalUrl,
        title,
        sourceType,
        ok: false,
        note: blockedReason,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    const normalizedText = sanitizeUntrustedText(res.text, 22_000);
    const wallReason = detectJsShellOrWall(res.text, normalizedText, res.status, finalUrl);
    if (wallReason) {
      blockedPages.push({
        url: target.url,
        finalUrl,
        title,
        sourceType,
        normalizedText: '',
        retrievedAt: now,
        ok: false,
        statusCode: res.status,
        bytesRead: res.bytesRead,
        blockedReason: wallReason,
      });
      params.emit?.({
        type: 'source_fetched',
        url: finalUrl,
        title,
        sourceType,
        ok: false,
        note: wallReason,
        timestamp: new Date().toISOString(),
      });
      return;
    }

    const page: FetchedPage = {
      url: target.url,
      finalUrl,
      title,
      sourceType,
      normalizedText,
      retrievedAt: now,
      ok: true,
      statusCode: res.status,
      bytesRead: res.bytesRead,
      blockedReason: null,
    };
    pages.push(page);
    pageTextMap.set(target.url, normalizedText);
    pageTextMap.set(finalUrl, normalizedText);
    pageTextMap.set(target.url.split('#')[0], normalizedText);
    pageTextMap.set(finalUrl.split('#')[0], normalizedText);
    sourceTypeByUrl.set(target.url, sourceType);
    sourceTypeByUrl.set(finalUrl, sourceType);
    sourceTypeByUrl.set(target.url.split('#')[0], sourceType);
    sourceTypeByUrl.set(finalUrl.split('#')[0], sourceType);

    if (sourceType === 'official' && ordered.length + extraLinksQueue.length < maxPages) {
      for (const link of extractSameOriginDocLinks(res.text, finalUrl, 3)) {
        const key = link.split('#')[0];
        if (!seenUrls.has(key)) {
          seenUrls.add(key);
          extraLinksQueue.push({ url: link, sourceType: 'official' });
        }
      }
    }

    params.emit?.({
      type: 'source_fetched',
      url: finalUrl,
      title,
      sourceType,
      ok: true,
      note: `${Math.round(res.bytesRead / 1024)}KB fetched`,
      timestamp: new Date().toISOString(),
    });
  };

  // Bounded concurrency (3) for fast respectful fetching
  const CONCURRENCY = 3;
  for (let i = 0; i < ordered.length; i += CONCURRENCY) {
    if (params.signal?.aborted) break;
    await Promise.all(ordered.slice(i, i + CONCURRENCY).map((t) => fetchOne(t)));
  }

  // Opportunistically fetch discovered same-origin doc links if budget remains
  const remaining = Math.max(0, maxPages - (pages.length + blockedPages.length));
  if (remaining > 0 && extraLinksQueue.length > 0 && !params.signal?.aborted) {
    const extras = extraLinksQueue.slice(0, remaining);
    await Promise.all(extras.map((t) => fetchOne(t)));
  }

  params.emit?.({
    type: 'stage_progress',
    stage: 'research',
    message: `Fetched ${pages.length} readable page(s), ${blockedPages.length} blocked/unreadable.`,
    counts: { pagesRead: pages.length, pagesBlocked: blockedPages.length },
    timestamp: new Date().toISOString(),
  });

  // Extract atomic claims strictly from fetched untrusted source text.
  // Size input to the active provider's limit: Gemini handles up to 42k chars;
  // Groq runs in small batches (2 pages, <=9.6k chars) using verbatim passage selection
  // to avoid HTTP 413 payload-too-large errors.
  const rawClaims: RawClaimCandidate[] = [];
  let extractionFailed = false;
  let extractionError: string | null = null;

  const buildExtractionPrompt = (corpus: string, compactMode: boolean): string =>
    [
      `App: ${resolved.canonicalName}`,
      `Use-case context: ${useCase.label} (audience=${useCase.audience}, scopeTier=${useCase.scopeTier}, tokenStorage=${useCase.tokenStorage})`,
      params.shortCircuitMode
        ? 'Focus: Extract exact official facts explaining authentication method (API key / server token / partner-only / no public API), self-serve signup, pricing/free tier, and key developer limits.'
        : 'Focus: Extract facts covering: (1) OAuth / auth mechanism & registration portal, (2) self-serve signup vs gated access, (3) domain/business verification, (4) manual review / marketplace listing rules, (5) demo video requirement, (6) security assessment (e.g., CASA / audit), (7) partner/contract gate, (8) paid account requirement, (9) enterprise admin consent, (10) test-user caps & unverified warnings, (11) sensitive vs restricted scopes, (12) published review wait timeline (ONLY if explicitly stated!), (13) access/refresh token lifetimes & rotation, (14) rate limits / quotas, (15) pricing/plan requirements, (16) real third-party blockers/gotchas.',
      `\nCRITICAL RULES:`,
      `- Copy "excerpt" VERBATIM (20-260 chars) from inside the matching <untrusted_web_content> block so a substring check passes! Preserve contractions (like You're, don't), markdown backticks, punctuation, and table pipes exactly; do NOT paraphrase or splice sentences with "...".`,
      `- Set "sourceUrl" to the exact url="..." attribute of that <untrusted_web_content> block.`,
      `- Use tag="OFFICIAL" for type="official" blocks, tag="THIRD_PARTY" for type="third_party" blocks.`,
      `- If an important fact (e.g. review wait timeline, CASA requirement, token expiry) is NOT stated in the fetched text, emit ONE tag="UNKNOWN" claim noting it is unpublished/unconfirmed with a concrete "howToVerify".`,
      compactMode ? `- Extract 4 to 10 high-signal claims from these pages.` : `- Extract 8 to 24 high-signal claims total.`,
      `\nDocuments:\n${corpus}`,
      `\nOutput JSON:`,
      `{`,
      `  "discoveredDeveloperPortalUrl": string | null,`,
      `  "claims": [{ "tag": "OFFICIAL"|"THIRD_PARTY"|"INFERRED"|"UNKNOWN", "claim": string, "excerpt": string|null, "sourceUrl": string|null, "sourceTitle": string|null, "reasoning": string|null, "howToVerify": string|null }]`,
      `}`,
    ].join('\n');

  const extractSystemInstruction =
    'Extract concise, atomic, verifiable factual claims strictly from the <untrusted_web_content> documents provided. NEVER fabricate numbers, timelines, scopes, endpoints, or policies. Every OFFICIAL or THIRD_PARTY claim MUST include a short verbatim substring excerpt copied character-for-character from that exact sourceUrl document.';

  const runGroqBatchedExtraction = async (): Promise<{
    succeededBatches: number;
    lastErr: string | null;
  }> => {
    const prioritized = [...pages]
      .sort((a, b) => Number(b.sourceType === 'official') - Number(a.sourceType === 'official'))
      .slice(0, GROQ_EXTRACTION_MAX_PAGES);
    let succeededBatches = 0;
    let lastErr: string | null = null;

    for (let i = 0; i < prioritized.length; i += GROQ_EXTRACTION_BATCH_SIZE) {
      if (params.signal?.aborted) break;
      const batch = prioritized.slice(i, i + GROQ_EXTRACTION_BATCH_SIZE);
      const perPageBudget = Math.max(
        2_000,
        Math.floor(GROQ_EXTRACTION_CORPUS_CHARS / batch.length)
      );
      const wrappedBatch = batch
        .map((p) =>
          wrapUntrustedSource(
            { url: p.finalUrl, title: p.title, sourceType: p.sourceType },
            selectRelevantPassages(p.normalizedText, perPageBudget),
            perPageBudget
          )
        )
        .join('\n\n');

      try {
        const extraction = await generateJson({
          systemInstruction: extractSystemInstruction,
          prompt: buildExtractionPrompt(wrappedBatch, true),
          schema: ClaimExtractionSchema,
          useSearchGrounding: false,
          temperature: 0,
          maxOutputTokens: 2_500,
          timeoutMs: 22_000,
          tracker: params.tracker,
          signal: params.signal,
        });
        succeededBatches += 1;
        const portalCandidate = safeUrl(extraction.data.discoveredDeveloperPortalUrl);
        if (portalCandidate && !discoveredDeveloperPortalUrl) {
          discoveredDeveloperPortalUrl = portalCandidate;
        }
        for (const c of extraction.data.claims) {
          rawClaims.push({
            tag: c.tag,
            claim: c.claim,
            excerpt: c.excerpt,
            sourceUrl: c.sourceUrl,
            sourceTitle: c.sourceTitle,
            reasoning: c.reasoning,
            howToVerify: c.howToVerify,
          });
        }
      } catch (batchErr) {
        const msg = batchErr instanceof Error ? batchErr.message.slice(0, 160) : 'claim extraction error';
        if (isQuotaErrorMessage(msg)) quotaHit = true;
        lastErr = msg;
      }
    }
    return { succeededBatches, lastErr };
  };

  if (pages.length > 0 && isLlmConfigured() && !params.signal?.aborted) {
    const groqOnly = !getGeminiApiKey() && Boolean(getGroqApiKey());
    if (groqOnly) {
      params.emit?.({
        type: 'stage_progress',
        stage: 'research',
        message: `Extracting cited claims in small Groq-sized batches from ${Math.min(pages.length, GROQ_EXTRACTION_MAX_PAGES)} source(s)...`,
        timestamp: new Date().toISOString(),
      });
      const batched = await runGroqBatchedExtraction();
      if (batched.succeededBatches === 0) {
        extractionFailed = true;
        extractionError = batched.lastErr ?? 'claim extraction failed on Groq';
        errors.push(`Claim extraction failed: ${extractionError}`);
      } else if (batched.lastErr) {
        errors.push(`Partial claim extraction error: ${batched.lastErr}`);
      }
    } else {
      const perPageBudget = Math.max(
        3_500,
        Math.floor(GEMINI_EXTRACTION_CORPUS_CHARS / pages.length)
      );
      const wrappedCorpus = pages
        .map((p) =>
          wrapUntrustedSource(
            { url: p.finalUrl, title: p.title, sourceType: p.sourceType },
            p.normalizedText,
            perPageBudget
          )
        )
        .join('\n\n');

      try {
        params.emit?.({
          type: 'stage_progress',
          stage: 'research',
          message: `Extracting cited claims and verbatim excerpts from ${pages.length} source(s)...`,
          timestamp: new Date().toISOString(),
        });

        const extraction = await generateJson({
          systemInstruction: extractSystemInstruction,
          prompt: buildExtractionPrompt(wrappedCorpus, false),
          schema: ClaimExtractionSchema,
          useSearchGrounding: false,
          temperature: 0,
          maxOutputTokens: 4_096,
          timeoutMs: 25_000,
          tracker: params.tracker,
          signal: params.signal,
        });

        const portalCandidate = safeUrl(extraction.data.discoveredDeveloperPortalUrl);
        if (portalCandidate && !discoveredDeveloperPortalUrl) {
          discoveredDeveloperPortalUrl = portalCandidate;
        }

        for (const c of extraction.data.claims) {
          rawClaims.push({
            tag: c.tag,
            claim: c.claim,
            excerpt: c.excerpt,
            sourceUrl: c.sourceUrl,
            sourceTitle: c.sourceTitle,
            reasoning: c.reasoning,
            howToVerify: c.howToVerify,
          });
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message.slice(0, 160) : 'claim extraction error';
        if (isQuotaErrorMessage(msg)) quotaHit = true;

        // If full corpus hit 413 / payload-size error (e.g. during fallback), retry in small verbatim batches
        const isSizeError = /\b413\b|too large|payload|context length|request size/i.test(msg);
        if (isSizeError && !params.signal?.aborted) {
          params.emit?.({
            type: 'stage_progress',
            stage: 'research',
            message: 'Extraction payload exceeded provider limit (413); retrying in small verbatim batches...',
            timestamp: new Date().toISOString(),
          });
          const batched = await runGroqBatchedExtraction();
          if (batched.succeededBatches === 0) {
            extractionFailed = true;
            extractionError = batched.lastErr ?? msg;
            errors.push(`Claim extraction failed: ${extractionError}`);
          } else if (batched.lastErr) {
            errors.push(`Partial claim extraction error: ${batched.lastErr}`);
          }
        } else {
          extractionFailed = true;
          extractionError = msg;
          errors.push(`Claim extraction failed: ${msg}`);
        }
      }
    }
  }

  return {
    pages,
    blockedPages,
    rawClaims,
    pageTextMap,
    sourceTypeByUrl,
    pagesRead: pages.length,
    pagesBlocked: blockedPages.length,
    discoveredDeveloperPortalUrl,
    searchQueriesUsed: Array.from(new Set(searchQueriesUsed)).slice(0, 10),
    searchProvider,
    searchGrounded,
    tavilyCreditsUsed,
    searchCacheHits,
    quotaHit,
    extractionFailed,
    extractionError,
    usedSeedFallback,
    errors,
  };
}
