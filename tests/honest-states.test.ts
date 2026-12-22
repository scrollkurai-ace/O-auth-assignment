import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  computeDifficulty,
  defaultFalseGates,
  defaultUnknownGates,
  evaluateForUseCase,
} from '@/lib/rubric';
import {
  sanitizeDeveloperConsoleUrl,
  synthesizeGuide,
} from '@/lib/pipeline/synthesize';
import { TokenUsageTracker } from '@/lib/pipeline/llm';
import { DEFAULT_USE_CASE, READINESS_RUNG_META, type ReadinessRung } from '@/lib/schema';
import type { ComposioCheckResult, OAuthProbeOutput } from '@/lib/interfaces';

function makeBaseProbeOutput(ok = false): OAuthProbeOutput {
  return {
    probes: [
      {
        probeType: 'well_known_oauth',
        method: 'GET',
        url: 'https://instagram.com/.well-known/oauth-authorization-server',
        requestSummary: 'GET /.well-known/oauth-authorization-server',
        statusCode: ok ? 404 : null,
        responseSummary: ok ? 'HTTP 404' : 'timeout',
        testedAt: '2026-12-22T12:00:00.000Z',
        ok,
      },
    ],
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

function makeComposioUnknown(): ComposioCheckResult {
  return {
    check: {
      provider: 'composio',
      status: 'unknown',
      docsUrl: 'https://docs.composio.dev/toolkits/managed-auth',
      toolkitSlug: null,
      managedAuthNote: 'Key not configured.',
      pros: [],
      cons: [],
      tradeoffs: [],
      claimIds: [],
      checkedAt: '2026-12-22T12:00:00.000Z',
    },
    evidence: [],
    probe: {
      probeType: 'composio_docs',
      method: 'GET',
      url: 'https://backend.composio.dev/api/v3/toolkits/instagram',
      requestSummary: 'GET Composio toolkit API',
      statusCode: null,
      responseSummary: 'Skipped: COMPOSIO_API_KEY not set',
      testedAt: '2026-12-22T12:00:00.000Z',
      ok: false,
    },
  };
}

describe('Phase 2A: Honest states and tri-state rubric', () => {
  const origGeminiKey = process.env.GEMINI_API_KEY;
  const origGroqKey = process.env.GROQ_API_KEY;

  afterEach(() => {
    process.env.GEMINI_API_KEY = origGeminiKey;
    process.env.GROQ_API_KEY = origGroqKey;
    vi.restoreAllMocks();
  });

  it('never maps score 0 or unknown gates to Easy', () => {
    const unknownRes = computeDifficulty(defaultUnknownGates(), 'oauth2');
    expect(unknownRes.rated).toBe(false);
    expect(unknownRes.difficulty).toBeNull();
    expect(unknownRes.score).toBeNull();
    expect(unknownRes.missingEvidence.length).toBeGreaterThan(0);

    const partialGates = { ...defaultFalseGates(), self_serve_signup: true, manual_review: null };
    const partialRes = computeDifficulty(partialGates, 'oauth2');
    expect(partialRes.rated).toBe(false);
    expect(partialRes.difficulty).toBeNull();
    expect(partialRes.score).toBeNull();
    expect(partialRes.missingEvidence.some((m) => m.includes('Manual provider review'))).toBe(true);
  });

  it('returns Not rated when zero pages or zero official claims exist even if all gates are false', () => {
    const allFalseSelfServe = { ...defaultFalseGates(), self_serve_signup: true };
    const noPages = computeDifficulty(allFalseSelfServe, 'oauth2', {
      pagesRead: 0,
      officialClaimCount: 3,
      hasRegistrationEvidence: true,
      hasProductionAccessEvidence: true,
    });
    expect(noPages.rated).toBe(false);
    expect(noPages.difficulty).toBeNull();
    expect(noPages.score).toBeNull();

    const noOfficial = computeDifficulty(allFalseSelfServe, 'oauth2', {
      pagesRead: 2,
      officialClaimCount: 0,
      hasRegistrationEvidence: true,
      hasProductionAccessEvidence: true,
    });
    expect(noOfficial.rated).toBe(false);
    expect(noOfficial.difficulty).toBeNull();
    expect(noOfficial.score).toBeNull();

    const missingProd = computeDifficulty(allFalseSelfServe, 'oauth2', {
      pagesRead: 2,
      officialClaimCount: 2,
      hasRegistrationEvidence: true,
      hasProductionAccessEvidence: false,
    });
    expect(missingProd.rated).toBe(false);
    expect(missingProd.difficulty).toBeNull();
  });

  it('returns Not rated for unknown authType and keeps use-case simulation disabled when unrated', () => {
    const res = computeDifficulty(defaultFalseGates(), 'unknown');
    expect(res.rated).toBe(false);
    expect(res.difficulty).toBeNull();
    expect(res.score).toBeNull();

    const baseLadder: ReadinessRung[] = (['L1_TEST', 'L2_PILOT', 'L3_PRODUCTION', 'L4_SCALE'] as const).map(
      (id) => ({
        id,
        title: READINESS_RUNG_META[id].title,
        definition: READINESS_RUNG_META[id].definition,
        status: 'ready',
        difficulty: 'Easy',
        summary: 'Test',
        blockers: [],
        prerequisites: [],
        claimIds: [],
      })
    );
    const sim = evaluateForUseCase(
      defaultUnknownGates(),
      'oauth2',
      baseLadder,
      { audience: 'public', scopeTier: 'narrow' },
      [],
      false
    );
    expect(sim.rubric.rated).toBe(false);
    expect(sim.rubric.difficulty).toBeNull();
    expect(sim.ladder.every((r) => r.status === null && r.difficulty === null)).toBe(true);
  });

  it('rejects bare consumer homepages as developer console URLs', () => {
    expect(sanitizeDeveloperConsoleUrl('https://instagram.com', 'https://instagram.com')).toBeNull();
    expect(sanitizeDeveloperConsoleUrl('https://quickbooks.intuit.com/', 'https://quickbooks.intuit.com')).toBeNull();
    expect(
      sanitizeDeveloperConsoleUrl('https://developers.facebook.com/apps/', 'https://instagram.com')
    ).toBe('https://developers.facebook.com/apps/');
    expect(
      sanitizeDeveloperConsoleUrl('https://developer.intuit.com', 'https://quickbooks.intuit.com')
    ).toBe('https://developer.intuit.com/');
    expect(
      sanitizeDeveloperConsoleUrl('https://github.com/settings/developers', 'https://github.com')
    ).toBe('https://github.com/settings/developers');
  });

  it('produces failed/unrated guide with no drafts, no AGENT_DONE, and no consumer consoleUrl on 0 pages + 429/timeout', async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GROQ_API_KEY;

    const guide = await synthesizeGuide({
      resolved: {
        query: 'Instagram',
        canonicalName: 'Instagram',
        slug: 'instagram',
        officialDomains: ['instagram.com'],
        websiteUrl: 'https://instagram.com',
        developerPortalUrl: 'https://instagram.com',
        apiDocsUrls: [],
        ambiguous: false,
        candidates: [],
        confidence: 'medium',
        note: null,
      },
      classification: {
        authType: 'unknown',
        supportsOAuth2: false,
        supportsOAuth1a: false,
        supportsApiKey: false,
        shortCircuit: false,
        reason: 'HTTP 429 during classification',
        evidence: [],
      },
      useCase: DEFAULT_USE_CASE,
      research: {
        pages: [],
        blockedPages: [],
        rawClaims: [],
        pageTextMap: new Map(),
        discoveredDeveloperPortalUrl: null,
        searchQueriesUsed: [],
        pagesRead: 0,
        pagesBlocked: 1,
      },
      verified: null,
      probeOutput: makeBaseProbeOutput(false),
      composioResult: makeComposioUnknown(),
      tracker: new TokenUsageTracker(),
      durationMs: 500,
      partialReasons: ['HTTP 429 rate limit hit during research'],
    });

    expect(guide.verdictCard.runState).toBe('failed');
    expect(guide.verdictCard.rated).toBe(false);
    expect(guide.verdictCard.difficulty).toBeNull();
    expect(guide.verdictCard.score).toBeNull();
    expect(guide.verdictCard.developerPortalUrl).toBeNull();
    expect(guide.verdictCard.ladder.every((r) => r.status === null && r.difficulty === null)).toBe(true);
    expect(guide.verdictCard.timeModel.handsOnEffort.display).toBeNull();
    expect(guide.drafts).toEqual([]);
    expect(guide.prerequisites).toEqual([]);
    expect(guide.steps.some((s) => s.owner === 'AGENT_DONE')).toBe(false);
    expect(guide.steps.every((s) => s.consoleUrl === null)).toBe(true);
    expect(guide.reviewedBy).toBeNull();
    expect(guide.reviewedAt).toBeNull();
  });

  it('produces partial/unrated guide when blocked docs leave zero readable pages even with oauth2 guess', async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GROQ_API_KEY;

    const guide = await synthesizeGuide({
      resolved: {
        query: 'QuickBooks',
        canonicalName: 'QuickBooks',
        slug: 'quickbooks',
        officialDomains: ['quickbooks.intuit.com', 'developer.intuit.com'],
        websiteUrl: 'https://quickbooks.intuit.com',
        developerPortalUrl: 'https://quickbooks.intuit.com',
        apiDocsUrls: [],
        ambiguous: false,
        candidates: [],
        confidence: 'medium',
        note: null,
      },
      classification: {
        authType: 'oauth2',
        supportsOAuth2: true,
        supportsOAuth1a: false,
        supportsApiKey: false,
        shortCircuit: false,
        reason: 'Suspected OAuth 2.0',
        evidence: [],
      },
      useCase: DEFAULT_USE_CASE,
      research: {
        pages: [],
        blockedPages: [
          {
            url: 'https://developer.intuit.com/app/developer/qbo/docs/develop',
            finalUrl: 'https://developer.intuit.com/app/developer/qbo/docs/develop',
            title: 'Intuit Developer',
            sourceType: 'official',
            retrievedAt: '2026-12-22T12:00:00.000Z',
            normalizedText: '',
            ok: false,
            statusCode: 403,
            bytesRead: 0,
            blockedReason: 'HTTP 403 / JS-only shell',
          },
        ],
        rawClaims: [],
        pageTextMap: new Map(),
        discoveredDeveloperPortalUrl: 'https://developer.intuit.com/app/developer/qbo/docs/develop',
        searchQueriesUsed: [],
        pagesRead: 0,
        pagesBlocked: 1,
      },
      verified: null,
      probeOutput: makeBaseProbeOutput(false),
      composioResult: makeComposioUnknown(),
      tracker: new TokenUsageTracker(),
      durationMs: 900,
      partialReasons: ['All official documentation pages were blocked (HTTP 403 / JS-only).'],
    });

    expect(guide.verdictCard.runState).toBe('failed');
    expect(guide.verdictCard.rated).toBe(false);
    expect(guide.verdictCard.difficulty).toBeNull();
    expect(guide.verdictCard.score).toBeNull();
    expect(guide.drafts).toEqual([]);
    expect(guide.steps.some((s) => s.owner === 'AGENT_DONE')).toBe(false);
    expect(guide.verdictCard.developerPortalUrl).toBe(
      'https://developer.intuit.com/app/developer/qbo/docs/develop'
    );
  });
});
