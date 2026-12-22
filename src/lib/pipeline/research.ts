import { z } from 'zod';
import type { SafeFetchFn } from '@/lib/interfaces';
import type { ResolveResult, SSEEvent, UseCaseContext } from '@/lib/schema';
import { safeUrl } from '@/lib/utils';
import {
  extractHtmlTitle,
  generateJson,
  getMaxPages,
  isLlmConfigured,
  isSearchGroundingEnabled,
  sanitizeUntrustedText,
  wrapUntrustedSource,
  type TokenUsageTracker,
} from './llm';
import type { RawClaimCandidate } from './verify';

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
  pagesRead: number;
  pagesBlocked: number;
  discoveredDeveloperPortalUrl: string | null;
  searchQueriesUsed: string[];
  errors?: string[];
}

const KNOWN_OFFICIAL_DOC_HOSTS = [
  'learn.microsoft.com',
  'docs.microsoft.com',
  'developers.google.com',
  'cloud.google.com',
  'support.google.com',
  'developer.atlassian.com',
  'developer.salesforce.com',
  'developers.facebook.com',
  'developers.meta.com',
  'developer.apple.com',
  'developer.amazon.com',
  'developer.linkedin.com',
  'api.slack.com',
  'docs.github.com',
];

export function isOfficialUrl(url: string, officialDomains: string[]): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (KNOWN_OFFICIAL_DOC_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
      // Only treat multi-tenant doc portals (like learn.microsoft.com) as official if domain matches or URL path mentions product
      if (host === 'learn.microsoft.com' || host === 'docs.microsoft.com') {
        return true;
      }
      if (officialDomains.some((d) => host === d || host.endsWith(`.${d}`) || d.includes(host.split('.')[1] ?? '__'))) {
        return true;
      }
    }
    return officialDomains.some((domain) => {
      const clean = domain.toLowerCase().replace(/^www\./, '');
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

  const pushCandidate = (raw: string | null | undefined, hintType?: 'official' | 'third_party') => {
    const valid = safeUrl(raw);
    if (!valid) return;
    const key = valid.split('#')[0];
    if (seenUrls.has(key)) return;
    seenUrls.add(key);
    const inferredType = isOfficialUrl(valid, resolved.officialDomains)
      ? 'official'
      : hintType ?? 'third_party';
    candidateUrls.push({ url: valid, sourceType: inferredType });
  };

  for (const u of resolved.apiDocsUrls) pushCandidate(u, 'official');
  pushCandidate(resolved.developerPortalUrl, 'official');

  // Use Gemini + Google Search grounding to discover high-signal official & community URLs
  if (isLlmConfigured() && isSearchGroundingEnabled() && !params.signal?.aborted) {
    try {
      params.emit?.({
        type: 'stage_progress',
        stage: 'research',
        message: `Searching official docs & community reports for ${resolved.canonicalName}...`,
        timestamp: new Date().toISOString(),
      });

      const queryFocus = params.shortCircuitMode
        ? 'official API authentication overview (API key / token / partner access / no public API)'
        : 'official OAuth 2.0 docs, app registration, scopes, app review/verification, security assessment, rate limits, token lifetimes, pricing, marketplace listing rules, and community forum/GitHub reports of review delays or blockers';

      const discovery = await generateJson({
        prompt: [
          `Find real, public HTTP(S) documentation URLs for "${resolved.canonicalName}" (${resolved.officialDomains.join(', ') || 'domain unknown'}).`,
          `Use-case context: ${useCase.label}.`,
          `Target topics: ${queryFocus}.`,
          `Return up to ${Math.min(maxPages, 6)} officialUrls (prioritize docs/developer portals covering auth, scopes, verification/review, token lifetimes, rate limits, and pricing) and up to ${params.shortCircuitMode ? 1 : 2} communityUrls (Stack Overflow, GitHub issues, provider forums reporting real blockers/wait times).`,
          `Only return real URLs from search results; never invent paths.`,
          `Output JSON:`,
          `{ "officialUrls": string[], "communityUrls": string[], "developerPortalUrl": string | null, "searchQueries": string[] }`,
        ].join('\n'),
        useSearchGrounding: true,
        schema: UrlDiscoverySchema,
        timeoutMs: 16_000,
        temperature: 0,
        tracker: params.tracker,
        signal: params.signal,
      });

      for (const u of discovery.data.officialUrls) pushCandidate(u, 'official');
      for (const u of discovery.data.communityUrls) pushCandidate(u, 'third_party');
      // Also incorporate grounding chunk web URIs if we still need URLs
      for (const g of discovery.groundingSources) {
        if (candidateUrls.length >= maxPages + 4) break;
        pushCandidate(g.url);
      }
      const portal = safeUrl(discovery.data.developerPortalUrl);
      if (portal) discoveredDeveloperPortalUrl = portal;
      searchQueriesUsed.push(...discovery.data.searchQueries, ...discovery.searchQueries);
    } catch (err) {
      const msg = err instanceof Error ? err.message.slice(0, 160) : 'discovery error';
      errors.push(`URL discovery failed: ${msg}`);
      params.emit?.({
        type: 'stage_progress',
        stage: 'research',
        message: `Doc discovery failed safely (${msg.slice(0, 90)}); continuing with known official URLs only.`,
        timestamp: new Date().toISOString(),
      });
    }
  } else if (!isSearchGroundingEnabled() && candidateUrls.length === 0) {
    errors.push('Search grounding is disabled and no official developer docs URL was supplied for this app.');
  }

  // Do NOT fall back to fetching a bare consumer homepage as "official developer docs"
  if (candidateUrls.length === 0) {
    errors.push(`No official developer documentation URLs discovered for ${resolved.canonicalName}.`);
  }

  // Sort: official first, then third_party, capped to maxPages
  const ordered = [
    ...candidateUrls.filter((c) => c.sourceType === 'official'),
    ...candidateUrls.filter((c) => c.sourceType === 'third_party'),
  ].slice(0, maxPages);

  const pages: FetchedPage[] = [];
  const blockedPages: FetchedPage[] = [];
  const pageTextMap = new Map<string, string>();
  const extraLinksQueue: Array<{ url: string; sourceType: 'official' }> = [];

  const fetchOne = async (target: { url: string; sourceType: 'official' | 'third_party' }) => {
    if (params.signal?.aborted) return;
    const res = await safeFetch(target.url, { timeoutMs: 8_000, maxBytes: 512 * 1024 });
    const finalUrl = safeUrl(res.finalUrl) ?? target.url;
    const sourceType = isOfficialUrl(finalUrl, resolved.officialDomains) ? 'official' : target.sourceType;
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

  // Extract atomic claims strictly from fetched untrusted source text
  const rawClaims: RawClaimCandidate[] = [];
  if (pages.length > 0 && isLlmConfigured() && !params.signal?.aborted) {
    const perPageBudget = Math.max(3_500, Math.floor(42_000 / pages.length));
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
        systemInstruction:
          'Extract concise, atomic, verifiable factual claims strictly from the <untrusted_web_content> documents provided. NEVER fabricate numbers, timelines, scopes, endpoints, or policies. Every OFFICIAL or THIRD_PARTY claim MUST include a short verbatim substring excerpt copied character-for-character from that exact sourceUrl document.',
        prompt: [
          `App: ${resolved.canonicalName}`,
          `Use-case context: ${useCase.label} (audience=${useCase.audience}, scopeTier=${useCase.scopeTier}, tokenStorage=${useCase.tokenStorage})`,
          params.shortCircuitMode
            ? 'Focus: Extract exact official facts explaining authentication method (API key / server token / partner-only / no public API), self-serve signup, pricing/free tier, and key developer limits.'
            : 'Focus: Extract facts covering: (1) OAuth / auth mechanism & registration portal, (2) self-serve signup vs gated access, (3) domain/business verification, (4) manual review / marketplace listing rules, (5) demo video requirement, (6) security assessment (e.g., CASA / audit), (7) partner/contract gate, (8) paid account requirement, (9) enterprise admin consent, (10) test-user caps & unverified warnings, (11) sensitive vs restricted scopes, (12) published review wait timeline (ONLY if explicitly stated!), (13) access/refresh token lifetimes & rotation, (14) rate limits / quotas, (15) pricing/plan requirements, (16) real third-party blockers/gotchas.',
          `\nCRITICAL RULES:`,
          `- Copy "excerpt" VERBATIM (20-260 chars) from inside the matching <untrusted_web_content> block so a substring check passes! Do NOT paraphrase or splice sentences with "...".`,
          `- Set "sourceUrl" to the exact url="..." attribute of that <untrusted_web_content> block.`,
          `- Use tag="OFFICIAL" for type="official" blocks, tag="THIRD_PARTY" for type="third_party" blocks.`,
          `- If an important fact (e.g. review wait timeline, CASA requirement, token expiry) is NOT stated in the fetched text, emit ONE tag="UNKNOWN" claim noting it is unpublished/unconfirmed with a concrete "howToVerify".`,
          `- Extract 8 to 24 high-signal claims total.`,
          `\nDocuments:\n${wrappedCorpus}`,
          `\nOutput JSON:`,
          `{`,
          `  "discoveredDeveloperPortalUrl": string | null,`,
          `  "claims": [{ "tag": "OFFICIAL"|"THIRD_PARTY"|"INFERRED"|"UNKNOWN", "claim": string, "excerpt": string|null, "sourceUrl": string|null, "sourceTitle": string|null, "reasoning": string|null, "howToVerify": string|null }]`,
          `}`,
        ].join('\n'),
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
      errors.push(`Claim extraction failed: ${msg}`);
    }
  }

  return {
    pages,
    blockedPages,
    rawClaims,
    pageTextMap,
    pagesRead: pages.length,
    pagesBlocked: blockedPages.length,
    discoveredDeveloperPortalUrl,
    searchQueriesUsed: Array.from(new Set(searchQueriesUsed)).slice(0, 10),
    errors,
  };
}
