import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  MAX_SEARCHES_PER_APP,
  _clearSearchCacheForTests,
  createAppSearchBudget,
  searchWeb,
} from '@/lib/pipeline/search';
import { researchApp } from '@/lib/pipeline/research';
import { redactSecrets } from '@/lib/security/redact';
import { DEFAULT_USE_CASE } from '@/lib/schema';

describe('Tavily basic search, caching, 5-search cap, snippet isolation & redaction', () => {
  const origTavily = process.env.TAVILY_API_KEY;
  const origGemini = process.env.GEMINI_API_KEY;
  const origGroq = process.env.GROQ_API_KEY;
  const origGrounding = process.env.GEMINI_USE_SEARCH_GROUNDING;

  afterEach(() => {
    _clearSearchCacheForTests();
    if (origTavily === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = origTavily;
    if (origGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origGemini;
    if (origGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = origGroq;
    if (origGrounding === undefined) delete process.env.GEMINI_USE_SEARCH_GROUNDING;
    else process.env.GEMINI_USE_SEARCH_GROUNDING = origGrounding;
    vi.restoreAllMocks();
  });

  it('uses search_depth=basic, tracks Tavily credits, and serves repeat queries from cache', async () => {
    process.env.TAVILY_API_KEY = 'tvly-fake-test-key-000011112222';
    const budget = createAppSearchBudget(5);
    const fetchMock = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body.search_depth).toBe('basic');
      return new Response(
        JSON.stringify({
          results: [
            {
              url: 'https://linear.app/developers/oauth-2-0-authentication',
              title: 'Linear OAuth Docs',
              content: 'This snippet must never become evidence.',
            },
          ],
          usage: { credits: 1 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });

    const first = await searchWeb('Linear OAuth docs', { budget, fetchImpl: fetchMock });
    expect(first.provider).toBe('tavily');
    expect(first.creditsUsed).toBe(1);
    expect(first.cached).toBe(false);
    expect(budget.usedSearches).toBe(1);
    expect(budget.creditsUsed).toBe(1);

    const second = await searchWeb('Linear OAuth docs', { budget, fetchImpl: fetchMock });
    expect(second.cached).toBe(true);
    expect(second.creditsUsed).toBe(0);
    expect(budget.cacheHits).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('enforces max 5 searches per app budget', async () => {
    expect(MAX_SEARCHES_PER_APP).toBe(5);
    process.env.TAVILY_API_KEY = 'tvly-fake-test-key-000011112222';
    const budget = createAppSearchBudget(5);
    const fetchMock = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          results: [{ url: 'https://example.com/docs', title: 'Docs' }],
          usage: { credits: 1 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );

    for (let i = 1; i <= 5; i += 1) {
      const r = await searchWeb(`unique query ${i}`, { budget, fetchImpl: fetchMock });
      expect(r.error).toBeUndefined();
    }
    const sixth = await searchWeb('unique query 6', { budget, fetchImpl: fetchMock });
    expect(sixth.error).toMatch(/limit reached/i);
    expect(fetchMock).toHaveBeenCalledTimes(5);
  });

  it('treats Tavily HTTP 432 and 429 as quotaExceeded=true', async () => {
    process.env.TAVILY_API_KEY = 'tvly-fake-test-key-000011112222';
    const r432 = await searchWeb('quota test 432', {
      fetchImpl: vi.fn(async () => new Response('{"detail":"Usage limit exceeded"}', { status: 432 })),
    });
    expect(r432.quotaExceeded).toBe(true);
    expect(r432.grounded).toBe(false);

    const r429 = await searchWeb('quota test 429', {
      fetchImpl: vi.fn(async () => new Response('{"detail":"Too many requests"}', { status: 429 })),
    });
    expect(r429.quotaExceeded).toBe(true);
    expect(r429.grounded).toBe(false);
  });

  it('never inserts Tavily search snippets into pageTextMap or rawClaims when page fetch fails', async () => {
    process.env.TAVILY_API_KEY = 'tvly-fake-test-key-000011112222';
    delete process.env.GEMINI_API_KEY;
    delete process.env.GROQ_API_KEY;

    const snippetText = 'UNIQUE_SNIPPET_NEVER_EVIDENCE_12345';
    globalThis.fetch = vi.fn<typeof fetch>(async () =>
      new Response(
        JSON.stringify({
          results: [
            {
              url: 'https://acme.example/docs/oauth',
              title: 'Acme OAuth',
              content: snippetText,
            },
          ],
          usage: { credits: 1 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );

    const out = await researchApp({
      resolved: {
        query: 'Acme',
        canonicalName: 'Acme',
        slug: 'acme',
        officialDomains: ['acme.example'],
        websiteUrl: 'https://acme.example',
        developerPortalUrl: null,
        apiDocsUrls: [],
        ambiguous: false,
        candidates: [],
        confidence: 'high',
        note: null,
      },
      useCase: DEFAULT_USE_CASE,
      safeFetch: async (url) => ({
        ok: false,
        status: 403,
        finalUrl: url,
        contentType: 'text/html',
        text: '',
        bytesRead: 0,
        redirectChain: [],
        blockedReason: 'HTTP 403',
      }),
    });

    expect(out.pagesRead).toBe(0);
    expect(out.rawClaims).toEqual([]);
    expect(Array.from(out.pageTextMap.values()).join(' ')).not.toContain(snippetText);
    expect(out.tavilyCreditsUsed).toBeGreaterThanOrEqual(1);
  });

  it('redacts TAVILY_API_KEY, tvly-*, and ak_* keys cleanly', () => {
    process.env.TAVILY_API_KEY = 'tvly-dev-secret-abcdef1234567890';
    const out = redactSecrets(
      'Failed with tvly-dev-secret-abcdef1234567890 and ak_platformKey9876543210'
    );
    expect(out).not.toContain('tvly-dev-secret-abcdef1234567890');
    expect(out).not.toContain('ak_platformKey9876543210');
    expect(out).toContain('[REDACTED_TAVILY_KEY]');
    expect(out).toContain('[REDACTED_COMPOSIO_KEY]');
  });
});
