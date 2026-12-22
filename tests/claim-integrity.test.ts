import { describe, expect, it } from 'vitest';
import { checkClaimIntegrity, defaultFalseGates, emptyGateEvidence } from '@/lib/rubric';
import { DEFAULT_USE_CASE, GuideSchema, READINESS_RUNG_META, makeUseCaseKey, type GateEvidenceMap, type Guide } from '@/lib/schema';

function makeValidGuide(): Guide {
  const now = '2026-12-22T12:00:00.000Z';
  const gateEvidence: GateEvidenceMap = emptyGateEvidence('ev-1');
  gateEvidence.self_serve_signup = {
    value: true,
    status: 'confirmed',
    claimIds: ['ev-1'],
    note: 'Self-serve developer portal confirmed.',
  };

  return {
    version: '1.0',
    slug: 'example-app',
    appName: 'Example App',
    useCase: DEFAULT_USE_CASE,
    useCaseKey: makeUseCaseKey(DEFAULT_USE_CASE),
    provenance: 'agent_generated',
    reviewedBy: null,
    reviewedAt: null,
    generatedAt: now,
    verdictCard: {
      appName: 'Example App',
      slug: 'example-app',
      canonicalUrl: 'https://example.com',
      developerPortalUrl: 'https://developers.example.com',
      authType: 'oauth2',
      shortCircuited: false,
      shortCircuitReason: null,
      difficulty: 'Easy',
      score: 0,
      triggeredGates: [],
      missingEvidence: [],
      scoringRationale: ['Easy: self_serve_signup=true with zero friction gates.'],
      gates: { ...defaultFalseGates(), self_serve_signup: true },
      gateEvidence,
      ladder: (['L1_TEST', 'L2_PILOT', 'L3_PRODUCTION', 'L4_SCALE'] as const).map((id) => ({
        id,
        title: READINESS_RUNG_META[id].title,
        definition: READINESS_RUNG_META[id].definition,
        status: 'ready',
        difficulty: 'Easy',
        summary: `Ready for ${id}`,
        blockers: [],
        prerequisites: [],
        claimIds: ['ev-1'],
      })),
      timeModel: {
        handsOnEffort: {
          min: 15,
          max: 45,
          unit: 'minutes',
          display: '15–45 minutes',
          basis: 'Estimated based on standard OAuth registration steps.',
          published: false,
          claimIds: ['ev-1'],
        },
        providerReviewWait: {
          min: null,
          max: null,
          unit: null,
          display: 'Not published',
          basis: 'Official docs do not publish a review SLA.',
          published: false,
          claimIds: ['ev-1'],
        },
        likelyCalendarTime: {
          min: null,
          max: null,
          unit: null,
          display: 'Not published',
          basis: 'Depends on whether provider review is triggered.',
          published: false,
          claimIds: ['ev-1'],
        },
      },
      costs: {
        summary: 'Free developer account.',
        tiers: ['Free'],
        claimIds: ['ev-1'],
      },
      biggestBlocker: 'None identified for narrow scopes.',
      nextAction: 'Register an OAuth app in the developer portal.',
      lastChecked: now,
      summary: 'Standard OAuth 2.0 setup.',
      claimIds: ['ev-1'],
    },
    conceptClarification: {
      provider_oauth_app: 'App registered in developers.example.com.',
      integration: 'Your callback and token refresh code.',
      user_connection: 'One user’s encrypted token grant.',
      managed_oauth_app: 'Optional Composio pre-registered app.',
    },
    managedAuthCheck: {
      provider: 'composio',
      status: 'unknown',
      docsUrl: 'https://docs.composio.dev/toolkits/managed-auth',
      toolkitSlug: null,
      managedAuthNote: 'Not confirmed automatically.',
      pros: ['Faster setup'],
      cons: ['Shared branding'],
      tradeoffs: ['Speed vs branding control'],
      claimIds: ['ev-probe-1'],
      checkedAt: now,
    },
    prerequisites: [
      {
        id: 'prereq-1',
        category: 'account',
        title: 'Developer account',
        requiredForRung: 'L1_TEST',
        status: 'required',
        detail: 'Sign up at developers.example.com',
        owner: 'YOU',
        claimIds: ['ev-1'],
      },
    ],
    steps: [
      {
        number: 1,
        title: 'Probe well-known discovery metadata',
        consoleUrl: null,
        exactInputs: [],
        owner: 'AGENT_DONE',
        ownerProof: 'GET https://example.com/.well-known/oauth-authorization-server -> HTTP 404 at 2026-12-22T12:00:00Z',
        doneWhen: 'Discovery probe logged.',
        targetRung: 'L1_TEST',
        concept: 'integration',
        notes: null,
        claimIds: ['ev-probe-1'],
      },
      {
        number: 2,
        title: 'Create OAuth app in console',
        consoleUrl: 'https://developers.example.com',
        exactInputs: [{ key: 'Redirect URI', value: 'https://[YOUR_DOMAIN]/callback', isPlaceholder: true }],
        owner: 'YOU',
        ownerProof: null,
        doneWhen: 'Client ID issued.',
        targetRung: 'L1_TEST',
        concept: 'provider_oauth_app',
        notes: null,
        claimIds: ['ev-1'],
      },
    ],
    drafts: [],
    gotchas: [
      {
        id: 'gotcha-1',
        symptom: 'Redirect mismatch',
        workaround: 'Ensure exact trailing slash match.',
        escalationPath: 'Contact provider support.',
        severity: 'medium',
        claimIds: ['ev-1'],
      },
    ],
    verificationLedger: {
      testedItems: [],
      notTestedItems: ['Full user authorization flow'],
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
        probesRun: 1,
        probeErrors: 0,
        durationMs: 1200,
        isStaticSnapshot: false,
        inputTokens: 100,
        outputTokens: 50,
        estimatedCostUsd: null,
        modelUsed: 'gemini-2.5-flash',
        partial: false,
        partialReasons: [],
      },
    },
    sources: [],
    evidence: [
      {
        id: 'ev-1',
        tag: 'OFFICIAL',
        claim: 'Example App provides self-serve OAuth app creation.',
        excerpt: 'Create your OAuth app from the developer portal.',
        sourceUrl: 'https://developers.example.com/docs/oauth',
        sourceTitle: 'Example App OAuth Docs',
        retrievedAt: now,
        reasoning: null,
        howToVerify: null,
      },
      {
        id: 'ev-probe-1',
        tag: 'TESTED',
        claim: 'Well-known discovery returned HTTP 404.',
        excerpt: 'HTTP 404',
        sourceUrl: 'https://example.com/.well-known/oauth-authorization-server',
        sourceTitle: 'OAuth Discovery Probe',
        retrievedAt: now,
        reasoning: null,
        howToVerify: null,
      },
    ],
  };
}

describe('GuideSchema & checkClaimIntegrity', () => {
  it('passes a valid Guide with all claimIds resolved and AGENT_DONE backed by ownerProof', () => {
    const guide = makeValidGuide();
    const parsed = GuideSchema.safeParse(guide);
    expect(parsed.success).toBe(true);

    const report = checkClaimIntegrity(guide);
    expect(report.valid).toBe(true);
    expect(report.missingClaimIds).toEqual([]);
    expect(report.uncitedSections).toEqual([]);
    expect(report.agentDoneWithoutProof).toEqual([]);
  });

  it('catches missing claimIds referenced across verdict, ladder, prerequisites, steps, and gotchas', () => {
    const guide = makeValidGuide();
    guide.verdictCard.claimIds.push('ev-missing-verdict');
    guide.verdictCard.ladder[0].claimIds = ['ev-missing-ladder'];
    guide.prerequisites[0].claimIds = ['ev-missing-prereq'];
    guide.steps[1].claimIds = ['ev-missing-step'];
    guide.gotchas[0].claimIds = ['ev-missing-gotcha'];

    const report = checkClaimIntegrity(guide);
    expect(report.valid).toBe(false);
    expect(report.missingClaimIds).toContain('verdictCard:ev-missing-verdict');
    expect(report.missingClaimIds).toContain('ladder.L1_TEST:ev-missing-ladder');
    expect(report.missingClaimIds).toContain('prerequisites.prereq-1:ev-missing-prereq');
    expect(report.missingClaimIds).toContain('steps.2:ev-missing-step');
    expect(report.missingClaimIds).toContain('gotchas.gotcha-1:ev-missing-gotcha');
  });

  it('rejects AGENT_DONE without ownerProof in both GuideSchema and checkClaimIntegrity', () => {
    const nullProofGuide = makeValidGuide();
    nullProofGuide.steps[0].ownerProof = null;
    expect(GuideSchema.safeParse(nullProofGuide).success).toBe(false);
    const r1 = checkClaimIntegrity(nullProofGuide);
    expect(r1.valid).toBe(false);
    expect(r1.agentDoneWithoutProof).toEqual([1]);

    const whitespaceProofGuide = makeValidGuide();
    whitespaceProofGuide.steps[0].ownerProof = '   ';
    expect(GuideSchema.safeParse(whitespaceProofGuide).success).toBe(false);
    const r2 = checkClaimIntegrity(whitespaceProofGuide);
    expect(r2.valid).toBe(false);
    expect(r2.agentDoneWithoutProof).toEqual([1]);
  });

  it('flags uncited sections when claimIds arrays are empty', () => {
    const guide = makeValidGuide();
    guide.verdictCard.costs.claimIds = [];
    guide.steps[1].claimIds = [];
    guide.gotchas[0].claimIds = [];
    guide.verdictCard.gateEvidence.self_serve_signup.claimIds = [];

    const report = checkClaimIntegrity(guide);
    expect(report.uncitedSections).toContain('verdictCard.costs');
    expect(report.uncitedSections).toContain('steps.2');
    expect(report.uncitedSections).toContain('gotchas.gotcha-1');
    expect(report.uncitedSections).toContain('gateEvidence.self_serve_signup');
  });
});
