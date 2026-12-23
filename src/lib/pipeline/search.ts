import type { SafeFetchFn } from '@/lib/interfaces';
import { safeUrl } from '@/lib/utils';
import { redactSecrets } from '@/lib/security/redact';
import {
  generateJson,
  getGeminiApiKey,
  isSearchGroundingEnabled,
  type TokenUsageTracker,
} from './llm';
import { z } from 'zod';

export type SearchProviderName = 'tavily' | 'brave' | 'serper' | 'gemini_grounding' | 'none';

export const MAX_SEARCHES_PER_APP = 5;
const SEARCH_CACHE_TTL_MS = 15 * 60 * 1000;
const SEARCH_CACHE_MAX_ENTRIES = 200;

export interface SearchHit {
  url: string;
  title: string;
  /** Informational only; NEVER used as evidence or excerpt matching. */
  snippet?: string;
}

export interface WebSearchResult {
  provider: SearchProviderName;
  grounded: boolean;
  hits: SearchHit[];
  queries: string[];
  creditsUsed: number;
  cached: boolean;
  quotaExceeded: boolean;
  error?: string;
}

const searchCache = new Map<string, { expiresAt: number; value: WebSearchResult }>();

export function _clearSearchCacheForTests(): void {
  searchCache.clear();
}

function getCacheKey(provider: SearchProviderName, query: string, maxResults: number): string {
  return `${provider}|${maxResults}|${query.trim().toLowerCase().replace(/\s+/g, ' ')}`;
}

function readCache(key: string): WebSearchResult | null {
  const entry = searchCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    searchCache.delete(key);
    return null;
  }
  return { ...entry.value, creditsUsed: 0, cached: true };
}

function writeCache(key: string, result: WebSearchResult): void {
  if (result.quotaExceeded || result.error || result.hits.length === 0) return;
  if (searchCache.size >= SEARCH_CACHE_MAX_ENTRIES) {
    const oldest = searchCache.keys().next().value;
    if (oldest !== undefined) searchCache.delete(oldest);
  }
  searchCache.set(key, {
    expiresAt: Date.now() + SEARCH_CACHE_TTL_MS,
    value: { ...result, cached: false },
  });
}

const GeminiUrlDiscoverySchema = z.object({
  urls: z
    .array(
      z.object({
        url: z.string(),
        title: z.string().default(''),
      })
    )
    .default([]),
  searchQueries: z.array(z.string()).default([]),
});

export function detectConfiguredSearchProvider(): SearchProviderName {
  if (process.env.TAVILY_API_KEY?.trim()) return 'tavily';
  if (process.env.BRAVE_SEARCH_API_KEY?.trim() || process.env.BRAVE_API_KEY?.trim()) return 'brave';
  if (process.env.SERPER_API_KEY?.trim()) return 'serper';
  if (getGeminiApiKey() && isSearchGroundingEnabled()) return 'gemini_grounding';
  return 'none';
}

export function isQuotaErrorMessage(msg: string | null | undefined): boolean {
  if (!msg) return false;
  return /\b(429|432)\b|RESOURCE_EXHAUSTED|quota\s+exceeded|rate.?limit|exceeded\s+your\s+current\s+quota|usage\s+limit|out\s+of\s+credits/i.test(
    msg
  );
}

export interface SearchBudget {
  readonly maxSearches: number;
  usedSearches: number;
  creditsUsed: number;
  cacheHits: number;
  canSearch: () => boolean;
}

export function createAppSearchBudget(maxSearches = MAX_SEARCHES_PER_APP): SearchBudget {
  const budget: SearchBudget = {
    maxSearches: Math.max(1, Math.min(maxSearches, MAX_SEARCHES_PER_APP)),
    usedSearches: 0,
    creditsUsed: 0,
    cacheHits: 0,
    canSearch() {
      return budget.usedSearches < budget.maxSearches;
    },
  };
  return budget;
}

/**
 * Decoupled web search adapter. Keeps URL discovery completely separate from
 * LLM claim extraction so ANY LLM (Gemini or Groq) can process fetched pages.
 * Search snippets are NEVER evidence: callers must fetch the page and verify
 * verbatim excerpts against fetched text.
 * Uses Tavily `search_depth: "basic"`, enforces <=5 searches/app via SearchBudget,
 * and caches successful results in memory.
 */
export async function searchWeb(
  query: string,
  opts: {
    maxResults?: number;
    budget?: SearchBudget;
    signal?: AbortSignal;
    tracker?: TokenUsageTracker;
    fetchImpl?: typeof fetch;
    safeFetch?: SafeFetchFn;
  } = {}
): Promise<WebSearchResult> {
  const provider = detectConfiguredSearchProvider();
  const maxResults = Math.max(1, Math.min(opts.maxResults ?? 6, 10));
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;

  if (provider === 'none') {
    return {
      provider: 'none',
      grounded: false,
      hits: [],
      queries: [],
      creditsUsed: 0,
      cached: false,
      quotaExceeded: false,
      error:
        'No web search provider configured (set TAVILY_API_KEY, BRAVE_SEARCH_API_KEY, SERPER_API_KEY, or enable Gemini search grounding quota).',
    };
  }

  if (opts.budget && !opts.budget.canSearch()) {
    return {
      provider,
      grounded: false,
      hits: [],
      queries: [],
      creditsUsed: 0,
      cached: false,
      quotaExceeded: false,
      error: `Per-app search limit reached (${opts.budget.maxSearches} searches max).`,
    };
  }

  if (opts.signal?.aborted) {
    return {
      provider,
      grounded: false,
      hits: [],
      queries: [query],
      creditsUsed: 0,
      cached: false,
      quotaExceeded: false,
      error: 'Search aborted before request.',
    };
  }

  const cacheKey = getCacheKey(provider, query, maxResults);
  const cachedHit = readCache(cacheKey);
  if (cachedHit) {
    if (opts.budget) opts.budget.cacheHits += 1;
    return cachedHit;
  }

  if (opts.budget) opts.budget.usedSearches += 1;

  try {
    if (provider === 'tavily') {
      const apiKey = process.env.TAVILY_API_KEY!.trim();
      const res = await fetchFn('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: apiKey,
          query,
          search_depth: 'basic',
          max_results: maxResults,
          include_answer: false,
        }),
        signal: opts.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        const msg = `Tavily HTTP ${res.status}: ${redactSecrets(text.slice(0, 180))}`;
        return {
          provider: 'tavily',
          grounded: false,
          hits: [],
          queries: [query],
          creditsUsed: 0,
          cached: false,
          quotaExceeded: res.status === 429 || res.status === 432 || isQuotaErrorMessage(msg),
          error: msg,
        };
      }
      const data = JSON.parse(text) as {
        results?: Array<{ url?: string; title?: string; content?: string }>;
        usage?: { credits?: number };
      };
      const credits =
        typeof data.usage?.credits === 'number' && data.usage.credits >= 0 ? data.usage.credits : 1;
      if (opts.budget) opts.budget.creditsUsed += credits;

      const hits: SearchHit[] = [];
      for (const r of data.results ?? []) {
        const valid = safeUrl(r.url);
        if (!valid) continue;
        hits.push({ url: valid, title: r.title?.trim() || valid, snippet: r.content?.slice(0, 240) });
      }
      const result: WebSearchResult = {
        provider: 'tavily',
        grounded: hits.length > 0,
        hits: hits.slice(0, maxResults),
        queries: [query],
        creditsUsed: credits,
        cached: false,
        quotaExceeded: false,
      };
      writeCache(cacheKey, result);
      return result;
    }

    if (provider === 'brave') {
      const apiKey = (process.env.BRAVE_SEARCH_API_KEY || process.env.BRAVE_API_KEY)!.trim();
      const url = `https://api.search.brave.com/res/v1/web/search?q=${encodeURIComponent(query)}&count=${maxResults}`;
      const res = await fetchFn(url, {
        method: 'GET',
        headers: { Accept: 'application/json', 'X-Subscription-Token': apiKey },
        signal: opts.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        const msg = `Brave HTTP ${res.status}: ${redactSecrets(text.slice(0, 180))}`;
        return {
          provider: 'brave',
          grounded: false,
          hits: [],
          queries: [query],
          creditsUsed: 0,
          cached: false,
          quotaExceeded: res.status === 429 || isQuotaErrorMessage(msg),
          error: msg,
        };
      }
      const data = JSON.parse(text) as {
        web?: { results?: Array<{ url?: string; title?: string; description?: string }> };
      };
      const hits: SearchHit[] = [];
      for (const r of data.web?.results ?? []) {
        const valid = safeUrl(r.url);
        if (!valid) continue;
        hits.push({ url: valid, title: r.title?.trim() || valid, snippet: r.description?.slice(0, 240) });
      }
      const result: WebSearchResult = {
        provider: 'brave',
        grounded: hits.length > 0,
        hits: hits.slice(0, maxResults),
        queries: [query],
        creditsUsed: 0,
        cached: false,
        quotaExceeded: false,
      };
      writeCache(cacheKey, result);
      return result;
    }

    if (provider === 'serper') {
      const apiKey = process.env.SERPER_API_KEY!.trim();
      const res = await fetchFn('https://google.serper.dev/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-KEY': apiKey },
        body: JSON.stringify({ q: query, num: maxResults }),
        signal: opts.signal,
      });
      const text = await res.text();
      if (!res.ok) {
        const msg = `Serper HTTP ${res.status}: ${redactSecrets(text.slice(0, 180))}`;
        return {
          provider: 'serper',
          grounded: false,
          hits: [],
          queries: [query],
          creditsUsed: 0,
          cached: false,
          quotaExceeded: res.status === 429 || isQuotaErrorMessage(msg),
          error: msg,
        };
      }
      const data = JSON.parse(text) as {
        organic?: Array<{ link?: string; title?: string; snippet?: string }>;
      };
      const hits: SearchHit[] = [];
      for (const r of data.organic ?? []) {
        const valid = safeUrl(r.link);
        if (!valid) continue;
        hits.push({ url: valid, title: r.title?.trim() || valid, snippet: r.snippet?.slice(0, 240) });
      }
      const result: WebSearchResult = {
        provider: 'serper',
        grounded: hits.length > 0,
        hits: hits.slice(0, maxResults),
        queries: [query],
        creditsUsed: 0,
        cached: false,
        quotaExceeded: false,
      };
      writeCache(cacheKey, result);
      return result;
    }

    // gemini_grounding
    const res = await generateJson({
      prompt: [
        `Search the web for: ${query}`,
        `Return up to ${maxResults} real public HTTPS URLs directly from search results.`,
        `Output JSON: { "urls": [{ "url": string, "title": string }], "searchQueries": string[] }`,
      ].join('\n'),
      useSearchGrounding: true,
      schema: GeminiUrlDiscoverySchema,
      timeoutMs: 16_000,
      temperature: 0,
      tracker: opts.tracker,
      signal: opts.signal,
    });

    if (!res.searchGrounded) {
      return {
        provider: 'gemini_grounding',
        grounded: false,
        hits: [],
        queries: [...res.searchQueries, query],
        creditsUsed: 0,
        cached: false,
        quotaExceeded: false,
        error: 'Search call completed without grounding metadata (ungrounded fallback rejected).',
      };
    }

    const seen = new Set<string>();
    const hits: SearchHit[] = [];
    for (const g of res.groundingSources) {
      const valid = safeUrl(g.url);
      if (!valid || seen.has(valid)) continue;
      seen.add(valid);
      hits.push({ url: valid, title: g.title || valid });
    }
    for (const u of res.data.urls) {
      const valid = safeUrl(u.url);
      if (!valid || seen.has(valid)) continue;
      seen.add(valid);
      hits.push({ url: valid, title: u.title || valid });
    }

    const result: WebSearchResult = {
      provider: 'gemini_grounding',
      grounded: true,
      hits: hits.slice(0, maxResults),
      queries: Array.from(new Set([...res.data.searchQueries, ...res.searchQueries, query])),
      creditsUsed: 0,
      cached: false,
      quotaExceeded: false,
    };
    writeCache(cacheKey, result);
    return result;
  } catch (err) {
    const msg = redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 220);
    return {
      provider,
      grounded: false,
      hits: [],
      queries: [query],
      creditsUsed: 0,
      cached: false,
      quotaExceeded: isQuotaErrorMessage(msg),
      error: msg,
    };
  }
}
