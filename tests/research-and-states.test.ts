import { afterEach, describe, expect, it, vi } from 'vitest';
import { isOfficialUrl, MAX_DOC_FETCH_BYTES } from '@/lib/pipeline/research';
import {
  _clearSearchCacheForTests,
  detectConfiguredSearchProvider,
  isQuotaErrorMessage,
  searchWeb,
} from '@/lib/pipeline/search';
import { verifyClaims } from '@/lib/pipeline/verify';
import { classifyApp } from '@/lib/pipeline/classify';
import { synthesizeGuide } from '@/lib/pipeline/synthesize';
import { TokenUsageTracker } from '@/lib/pipeline/llm';
import { DEFAULT_USE_CASE } from '@/lib/schema';
import type { ComposioCheckResult, OAuthProbeOutput, SafeFetchFn } from '@/lib/interfaces';

vi.mock('server-only', () => ({}));
import { isQuotaFailedGuide, shouldOverwriteGuide } from '@/lib/db';

const ENV_KEYS = [
  'TAVILY_API_KEY',
  'BRAVE_SEARCH_API_KEY',
  'BRAVE_API_KEY',
  'SERPER_API_KEY',
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GROQ_API_KEY',
  'GEMINI_USE_SEARCH_GROUNDING',
] as const;

function snapshotEnv() {
  const snap: Record<string, string | undefined> = {};
  for (const k of ENV_KEYS) snap[k] = process.env[k];
  return snap;
}

function restoreEnv(snap: Record<string, string | undefined>) {
  for (const k of ENV_KEYS) {
    if (snap[k] === undefined) delete process.env[k];
    else process.env[k] = snap[k];
  }
}

function emptyProbe(): OAuthProbeOutput {
  return {
    probes: [],
    evidence: [],
    supportsPkce: null,
    supportsDcr: null,
    authorizationEndpoint: null,
    tokenEndpoint: null,
    issuer: null,
    portalWallDetected: null,
    portalWallNote: null,
  };
}

function unknownComposio(): ComposioCheckResult {
  return {
    check: {
      provider: 'composio',
      status: 'unknown',
      docsUrl: 'https://docs.composio.dev/toolkits/managed-auth',
      toolkitSlug: null,
      managedAuthNote: 'Unknown',
      pros: [],
      cons: [],
      tradeoffs: [],
      claimIds: [],
      checkedAt: '2026-12-23T00:00:00.000Z',
    },
    evidence: [],
    probe: {
      probeType: 'composio_docs',
      method: 'GET',
      url: 'https://backend.composio.dev/api/v3.1/toolkits/test',
      requestSummary: 'GET Composio',
      statusCode: null,
      responseSummary: 'Unknown',
      testedAt: '2026-12-23T00:00:00.000Z',
      ok: false,
    },
  };
}

describe('Step 2 & 3: Decoupled search, official-domain enforcement, 3 MB cap, unknown authType, zero-page failed, quota no-cache', () => {
  const envSnap = snapshotEnv();

  afterEach(() => {
    _clearSearchCacheForTests();
    restoreEnv(envSnap);
    vi.restoreAllMocks();
  });

  it('uses a 3 MB fetch limit for doc pages', () => {
    expect(MAX_DOC_FETCH_BYTES).toBe(3 * 1024 * 1024);
  });

  it('decouples web search from extraction and surfaces quota 429 cleanly without silent fallback', async () => {
    for (const k of ENV_KEYS) delete process.env[k];
    expect(detectConfiguredSearchProvider()).toBe('none');
    const noneRes = await searchWeb('Linear OAuth docs');
    expect(noneRes.provider).toBe('none');
    expect(noneRes.grounded).toBe(false);
    expect(noneRes.error).toMatch(/No web search provider configured/i);

    process.env.TAVILY_API_KEY = 'tvly_fake_test_key';
    expect(detectConfiguredSearchProvider()).toBe('tavily');

    const okRes = await searchWeb('Linear OAuth docs', {
      fetchImpl: vi.fn(async () =>
        new Response(
          JSON.stringify({
            results: [{ url: 'https://linear.app/developers/oauth-2-0-authentication', title: 'Linear OAuth' }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      ),
    });
    expect(okRes.provider).toBe('tavily');
    expect(okRes.grounded).toBe(true);
    expect(okRes.hits).toHaveLength(1);

    const quotaRes = await searchWeb('Linear OAuth quota test', {
      fetchImpl: vi.fn(async () => new Response('{"error":"quota exceeded"}', { status: 429 })),
    });
    expect(quotaRes.provider).toBe('tavily');
    expect(quotaRes.grounded).toBe(false);
    expect(quotaRes.quotaExceeded).toBe(true);
    expect(isQuotaErrorMessage(quotaRes.error)).toBe(true);
  });

  it('strictly scopes OFFICIAL domains and blocks unrelated multi-tenant doc hosts', () => {
    expect(isOfficialUrl('https://linear.app/developers/oauth-2-0-authentication', ['linear.app'])).toBe(true);
    expect(isOfficialUrl('https://docs.stripe.com/connect/oauth-reference', ['stripe.com'])).toBe(true);
    // Unrelated app citing learn.microsoft.com or developers.facebook.com must NOT be OFFICIAL
    expect(isOfficialUrl('https://learn.microsoft.com/en-us/azure/active-directory/', ['linear.app'])).toBe(false);
    expect(isOfficialUrl('https://developers.facebook.com/docs/instagram-platform', ['resend.com'])).toBe(false);
    expect(isOfficialUrl('https://learn.microsoft.com/en-us/linkedin/shared/authentication/', ['linkedin.com'])).toBe(true);
    expect(isOfficialUrl('https://developers.facebook.com/documentation/instagram-platform/x', ['instagram.com'])).toBe(true);
    expect(isOfficialUrl('https://developers.google.com/workspace/gmail/api/guides', ['mail.google.com'])).toBe(true);
    expect(isOfficialUrl('https://evil-blog.example/linear-oauth', ['linear.app'])).toBe(false);
  });

  it('downgrades OFFICIAL claims to THIRD_PARTY when fetched page is not on a confirmed official domain', async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GROQ_API_KEY;
    const url = 'https://blog.example.com/oauth-guide';
    const text = 'The app requires a manual review process lasting two weeks before launch.';
    const res = await verifyClaims({
      pageTextMap: new Map([[url, text]]),
      sourceTypeByUrl: new Map([[url, 'third_party']]),
      rawClaims: [
        {
          tag: 'OFFICIAL',
          claim: 'Manual review takes two weeks.',
          excerpt: 'manual review process lasting two weeks',
          sourceUrl: url,
          sourceTitle: 'Random Blog',
        },
      ],
    });
    expect(res.evidence[0].tag).toBe('THIRD_PARTY');
    expect(res.evidence[0].verification?.originalTag).toBe('OFFICIAL');
    expect(res.evidence[0].verification?.downgradeReason).toMatch(/not in confirmed official domains/i);
  });

  it('returns authType=unknown whenever zero source pages are fetched (never guesses)', async () => {
    process.env.GEMINI_API_KEY = 'fake-key-for-test';
    const mockFetch: SafeFetchFn = async (url) => ({
      ok: false,
      status: 404,
      finalUrl: url,
      contentType: 'text/plain',
      text: '',
      bytesRead: 0,
      redirectChain: [],
    });

    const classified = await classifyApp({
      resolved: {
        query: 'MysteryApp',
        canonicalName: 'MysteryApp',
        slug: 'mysteryapp',
        officialDomains: ['mystery.example'],
        websiteUrl: 'https://mystery.example',
        developerPortalUrl: null,
        apiDocsUrls: [],
        ambiguous: false,
        candidates: [],
        confidence: 'low',
        note: null,
      },
      safeFetch: mockFetch,
    });
    expect(classified.authType).toBe('unknown');
    expect(classified.shortCircuit).toBe(false);
  });

  it('marks 0 pages read as runState=failed even for api_key_only short-circuit and blocks caching quota-failed guides', async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GROQ_API_KEY;

    const guide = await synthesizeGuide({
      resolved: {
        query: 'Resend',
        canonicalName: 'Resend',
        slug: 'resend',
        officialDomains: ['resend.com'],
        websiteUrl: 'https://resend.com',
        developerPortalUrl: null,
        apiDocsUrls: [],
        ambiguous: false,
        candidates: [],
        confidence: 'high',
        note: null,
      },
      classification: {
        authType: 'api_key_only',
        supportsOAuth2: false,
        supportsOAuth1a: false,
        supportsApiKey: true,
        shortCircuit: true,
        reason: 'API key only',
        evidence: [],
      },
      useCase: DEFAULT_USE_CASE,
      research: {
        pages: [],
        blockedPages: [],
        rawClaims: [],
        pageTextMap: new Map(),
        pagesRead: 0,
        pagesBlocked: 0,
        discoveredDeveloperPortalUrl: null,
        searchQueriesUsed: [],
        quotaHit: true,
        errors: ['Search (gemini_grounding): HTTP 429 RESOURCE_EXHAUSTED'],
      },
      verified: null,
      probeOutput: emptyProbe(),
      composioResult: unknownComposio(),
      tracker: new TokenUsageTracker(),
      durationMs: 200,
      partialReasons: ['Search (gemini_grounding): HTTP 429 RESOURCE_EXHAUSTED'],
    });

    expect(guide.verdictCard.runState).toBe('failed');
    expect(guide.verdictCard.rated).toBe(false);
    expect(guide.verdictCard.difficulty).toBeNull();
    expect(isQuotaFailedGuide(guide)).toBe(true);
    expect(shouldOverwriteGuide(null, guide)).toBe(false);
  });
});
