import { afterEach, describe, expect, it } from 'vitest';
import { verifyClaims } from '@/lib/pipeline/verify';
import { checkClaimIntegrity, defaultFalseGates, emptyGateEvidence } from '@/lib/rubric';
import { DEFAULT_USE_CASE, READINESS_RUNG_META, makeUseCaseKey, type GateEvidenceMap, type Guide } from '@/lib/schema';

describe('Phase 2D: Verification ledger reconciliation & strict claim integrity', () => {
  const origGemini = process.env.GEMINI_API_KEY;
  const origGroq = process.env.GROQ_API_KEY;

  afterEach(() => {
    if (origGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origGemini;
    if (origGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = origGroq;
  });

  it('reconciles extracted === excerptsVerified + excerptsFailed + nonExcerptItems + dropped and records judgeSkipped when unconfigured', async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GROQ_API_KEY;

    const pageUrl = 'https://developer.example.com/oauth';
    const pageTextMap = new Map<string, string>([
      [pageUrl, 'Create an OAuth app in the developer console to get a client ID.'],
    ]);

    const result = await verifyClaims({
      pageTextMap,
      rawClaims: [
        {
          tag: 'OFFICIAL',
          claim: 'Developers create an OAuth app in the console.',
          excerpt: 'Create an OAuth app in the developer console',
          sourceUrl: pageUrl,
          sourceTitle: 'OAuth Docs',
        },
        {
          tag: 'OFFICIAL',
          claim: 'Review takes 99 days.',
          excerpt: 'Review takes exactly ninety-nine days',
          sourceUrl: pageUrl,
          sourceTitle: 'OAuth Docs',
        },
        {
          tag: 'UNKNOWN',
          claim: 'Exact review SLA is not published.',
          excerpt: null,
          sourceUrl: pageUrl,
          sourceTitle: 'OAuth Docs',
        },
        {
          tag: 'INFERRED',
          claim: 'Short',
          excerpt: null,
          sourceUrl: null,
          sourceTitle: null,
        },
        {
          tag: 'OFFICIAL',
          claim: 'Developers create an OAuth app in the console.', // duplicate -> dropped
          excerpt: 'Create an OAuth app in the developer console',
          sourceUrl: pageUrl,
          sourceTitle: 'OAuth Docs',
        },
      ],
    });

    const s = result.stats;
    expect(s.claimsExtracted).toBe(5);
    expect(s.excerptsVerified).toBe(1);
    expect(s.excerptsFailed).toBe(1);
    expect(s.nonExcerptItems).toBe(1);
    expect(s.dropped).toBe(2);
    expect(s.excerptsVerified + s.excerptsFailed + s.nonExcerptItems + s.dropped).toBe(
      s.claimsExtracted
    );
    expect(s.judgeSupported).toBe(0);
    expect(s.judgeSkipped).toBe(1);
    expect(result.evidence.find((e) => e.id === 'ev-1')?.verification?.judgeNote).toMatch(
      /skipped/i
    );
  });

  it('checkClaimIntegrity fails valid=false when published timeModel numbers or triggered gates lack claimIds', () => {
    const now = '2026-12-22T12:00:00.000Z';
    const gateEvidence: GateEvidenceMap = emptyGateEvidence('ev-1');
    gateEvidence.manual_review = {
      value: true,
      status: 'inferred',
      claimIds: [],
      note: 'Missing claimId',
    };

    const guide: Guide = {
      version: '1.0',
      slug: 'test-app',
      appName: 'Test App',
      useCase: DEFAULT_USE_CASE,
      useCaseKey: makeUseCaseKey(DEFAULT_USE_CASE),
      provenance: 'agent_generated',
      reviewedBy: null,
      reviewedAt: null,
      generatedAt: now,
      verdictCard: {
        appName: 'Test App',
        slug: 'test-app',
        canonicalUrl: 'https://test.example',
        developerPortalUrl: 'https://developer.test.example',
        authType: 'oauth2',
        shortCircuited: false,
        shortCircuitReason: null,
        runState: 'complete',
        rated: true,
        difficulty: 'Moderate',
        score: 20,
        triggeredGates: ['manual_review'],
        missingEvidence: [],
        scoringRationale: ['Manual review'],
        gates: { ...defaultFalseGates(), self_serve_signup: true, manual_review: true },
        gateEvidence,
        ladder: (['L1_TEST', 'L2_PILOT', 'L3_PRODUCTION', 'L4_SCALE'] as const).map((id) => ({
          id,
          title: READINESS_RUNG_META[id].title,
          definition: READINESS_RUNG_META[id].definition,
          status: 'ready',
          difficulty: 'Moderate',
          summary: 'ok',
          blockers: [],
          prerequisites: [],
          claimIds: ['ev-1'],
        })),
        timeModel: {
          handsOnEffort: { min: 1, max: 2, unit: 'hours', display: '1-2 hours', basis: 'docs', published: true, claimIds: [] },
          providerReviewWait: { min: null, max: null, unit: null, display: null, basis: 'not published', published: false, claimIds: [] },
          likelyCalendarTime: { min: null, max: null, unit: null, display: null, basis: 'not published', published: false, claimIds: [] },
        },
        costs: { summary: 'Free', tiers: [], claimIds: ['ev-1'] },
        biggestBlocker: 'Review',
        nextAction: 'Submit',
        lastChecked: now,
        summary: 'Summary',
        claimIds: ['ev-1'],
      },
      conceptClarification: {
        provider_oauth_app: 'App',
        integration: 'Int',
        user_connection: 'Conn',
        managed_oauth_app: 'Mgr',
      },
      managedAuthCheck: {
        provider: 'composio',
        status: 'unknown',
        docsUrl: 'https://docs.composio.dev/toolkits/managed-auth',
        toolkitSlug: null,
        managedAuthNote: 'Unknown',
        pros: [],
        cons: [],
        tradeoffs: [],
        claimIds: ['ev-1'],
        checkedAt: now,
      },
      prerequisites: [],
      steps: [],
      drafts: [],
      gotchas: [],
      verificationLedger: {
        testedItems: [],
        notTestedItems: [],
        openQuestions: [],
        conflicts: [],
        uncitedFlags: [],
        stats: {
          pagesRead: 1,
          pagesBlocked: 0,
          claimsExtracted: 1,
          excerptsVerified: 1,
          excerptsFailed: 0,
          judgeSupported: 1,
          judgeDowngraded: 0,
          judgeRejected: 0,
          judgeSkipped: 0,
          dropped: 0,
          nonExcerptItems: 0,
          probesRun: 0,
          probeErrors: 0,
          durationMs: 100,
          isStaticSnapshot: false,
          inputTokens: 0,
          outputTokens: 0,
          estimatedCostUsd: null,
          modelUsed: null,
          partial: false,
          partialReasons: [],
        },
      },
      sources: [],
      evidence: [
        {
          id: 'ev-1',
          tag: 'OFFICIAL',
          claim: 'Claim',
          excerpt: 'Claim',
          sourceUrl: 'https://developer.test.example',
          sourceTitle: 'Docs',
          retrievedAt: now,
          reasoning: null,
          howToVerify: null,
        },
      ],
    };

    const report = checkClaimIntegrity(guide);
    expect(report.valid).toBe(false);
    expect(report.uncitedSections).toContain('timeModel.handsOnEffort');
    expect(report.uncitedSections).toContain('gateEvidence.manual_review');
  });
});
