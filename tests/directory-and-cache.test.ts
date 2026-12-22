import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { resolveEffectiveProvenance, shouldOverwriteGuide, toDbLabel } from '@/lib/db';
import { mergeDirectoryEntries } from '@/lib/directory';
import { defaultFalseGates, defaultUnknownGates, emptyGateEvidence } from '@/lib/rubric';
import { DEFAULT_USE_CASE, READINESS_RUNG_META, makeUseCaseKey, type Guide, type SeedApp } from '@/lib/schema';

function makeGuide(overrides: {
  slug?: string;
  rated?: boolean;
  runState?: 'complete' | 'partial' | 'failed';
  partial?: boolean;
  pagesRead?: number;
  official?: boolean;
  provenance?: Guide['provenance'];
  reviewedBy?: string | null;
  reviewedAt?: string | null;
}): Guide {
  const now = '2026-12-22T12:00:00.000Z';
  const rated = overrides.rated ?? true;
  const runState = overrides.runState ?? 'complete';
  const partial = overrides.partial ?? runState !== 'complete';
  return {
    version: '1.0',
    slug: overrides.slug ?? 'acme',
    appName: 'Acme',
    useCase: DEFAULT_USE_CASE,
    useCaseKey: makeUseCaseKey(DEFAULT_USE_CASE),
    provenance: overrides.provenance ?? 'agent_generated',
    reviewedBy: overrides.reviewedBy ?? null,
    reviewedAt: overrides.reviewedAt ?? null,
    generatedAt: now,
    verdictCard: {
      appName: 'Acme',
      slug: overrides.slug ?? 'acme',
      canonicalUrl: 'https://acme.example',
      developerPortalUrl: 'https://developer.acme.example',
      authType: rated ? 'oauth2' : 'unknown',
      shortCircuited: false,
      shortCircuitReason: null,
      runState,
      rated,
      difficulty: rated ? 'Easy' : null,
      score: rated ? 0 : null,
      triggeredGates: [],
      missingEvidence: rated ? [] : ['Missing official docs'],
      scoringRationale: ['Test rationale'],
      gates: rated ? { ...defaultFalseGates(), self_serve_signup: true } : defaultUnknownGates(),
      gateEvidence: emptyGateEvidence('ev-1'),
      ladder: (['L1_TEST', 'L2_PILOT', 'L3_PRODUCTION', 'L4_SCALE'] as const).map((id) => ({
        id,
        title: READINESS_RUNG_META[id].title,
        definition: READINESS_RUNG_META[id].definition,
        status: rated ? 'ready' : null,
        difficulty: rated ? 'Easy' : null,
        summary: 'Summary',
        blockers: [],
        prerequisites: [],
        claimIds: ['ev-1'],
      })),
      timeModel: {
        handsOnEffort: { min: null, max: null, unit: null, display: null, basis: 'Not published', published: false, claimIds: [] },
        providerReviewWait: { min: null, max: null, unit: null, display: null, basis: 'Not published', published: false, claimIds: [] },
        likelyCalendarTime: { min: null, max: null, unit: null, display: null, basis: 'Not published', published: false, claimIds: [] },
      },
      costs: { summary: 'Unknown', tiers: [], claimIds: [] },
      biggestBlocker: 'None',
      nextAction: 'Test',
      lastChecked: now,
      summary: 'Summary',
      claimIds: ['ev-1'],
    },
    conceptClarification: {
      provider_oauth_app: 'App',
      integration: 'Integration',
      user_connection: 'Connection',
      managed_oauth_app: 'Managed',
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
      claimIds: [],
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
        pagesRead: overrides.pagesRead ?? (rated ? 2 : 0),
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
        inputTokens: 10,
        outputTokens: 10,
        estimatedCostUsd: null,
        modelUsed: 'gemini-3.5-flash-lite',
        partial,
        partialReasons: partial ? ['Incomplete run'] : [],
      },
    },
    sources: [],
    evidence: [
      {
        id: 'ev-1',
        tag: overrides.official === false ? 'UNKNOWN' : 'OFFICIAL',
        claim: 'Test claim',
        excerpt: 'Test claim',
        sourceUrl: 'https://developer.acme.example/docs',
        sourceTitle: 'Acme Docs',
        retrievedAt: now,
        reasoning: null,
        howToVerify: null,
      },
    ],
  };
}

describe('Phase 2B: Cache safety, reviewer provenance, and directory counts', () => {
  it('never overwrites an existing rated/complete guide with a failed, partial, or unrated run', () => {
    const good = makeGuide({ rated: true, runState: 'complete', pagesRead: 2, official: true });
    const failed = makeGuide({ rated: false, runState: 'failed', pagesRead: 0, official: false });
    const partial = makeGuide({ rated: true, runState: 'partial', partial: true, pagesRead: 1 });
    const zeroPages = makeGuide({ rated: true, runState: 'complete', pagesRead: 0, official: false });

    expect(shouldOverwriteGuide(good, failed)).toBe(false);
    expect(shouldOverwriteGuide(good, partial)).toBe(false);
    expect(shouldOverwriteGuide(good, zeroPages)).toBe(false);
    expect(shouldOverwriteGuide(null, failed)).toBe(true);
    expect(shouldOverwriteGuide(failed, good)).toBe(true);
    expect(shouldOverwriteGuide(good, good)).toBe(true);
  });

  it('never infers human_verified / human_reviewed without both reviewedBy and reviewedAt', () => {
    expect(resolveEffectiveProvenance('human_reviewed', { reviewedBy: null, reviewedAt: null })).toBe(
      'agent_generated'
    );
    expect(resolveEffectiveProvenance('human_reviewed', { reviewedBy: 'Ada', reviewedAt: null })).toBe(
      'agent_generated'
    );
    expect(
      resolveEffectiveProvenance('human_reviewed', { reviewedBy: 'Ada', reviewedAt: '2026-12-22' })
    ).toBe('human_verified');

    expect(toDbLabel('human_verified', null, null)).toBe('agent_generated');
    expect(toDbLabel('human_verified', 'Ada', '2026-12-22')).toBe('human_reviewed');
  });

  it('computes honest directory counts, preserves custom domain (dub.co), and keeps rated over unrated', () => {
    const seeds: SeedApp[] = [
      { slug: 'good-app', name: 'Good App', category: 'DevTools', website: 'https://good.example', tier: 'library', status: 'not_yet_investigated' },
      { slug: 'partial-app', name: 'Partial App', category: 'DevTools', website: 'https://partial.example', tier: 'library', status: 'not_yet_investigated' },
      { slug: 'failed-app', name: 'Failed App', category: 'DevTools', website: 'https://failed.example', tier: 'library', status: 'not_yet_investigated' },
      { slug: 'fresh-app', name: 'Fresh App', category: 'DevTools', website: 'https://fresh.example', tier: 'library', status: 'not_yet_investigated' },
    ];

    const merged = mergeDirectoryEntries(
      seeds,
      [
        {
          slug: 'good-app',
          useCaseKey: 'public_narrow',
          appName: 'Good App',
          domain: 'good.example',
          authType: 'oauth2',
          difficulty: 'Easy',
          provenance: 'human_verified', // missing reviewedBy/reviewedAt -> downgraded to agent_generated
          runState: 'partial', // should NOT overwrite rated demo file
          partial: true,
          rated: false,
          pagesRead: 0,
          claimsExtracted: 0,
          updatedAt: '2026-12-23T00:00:00.000Z',
        },
        {
          slug: 'partial-app',
          useCaseKey: 'public_narrow',
          appName: 'Partial App',
          domain: 'partial.example',
          authType: 'oauth2',
          difficulty: 'Easy', // bogus difficulty on partial run
          provenance: 'agent_generated',
          runState: 'partial',
          partial: true,
          rated: false,
          pagesRead: 1,
          claimsExtracted: 0,
          updatedAt: '2026-12-22T00:00:00.000Z',
        },
        {
          slug: 'failed-app',
          useCaseKey: 'public_narrow',
          appName: 'Failed App',
          domain: 'failed.example',
          authType: 'unknown',
          difficulty: 'Gated', // bogus difficulty on failed run
          provenance: 'agent_generated',
          runState: 'failed',
          partial: true,
          rated: false,
          pagesRead: 0,
          claimsExtracted: 0,
          updatedAt: '2026-12-22T00:00:00.000Z',
        },
        {
          slug: 'dub',
          useCaseKey: 'public_narrow',
          appName: 'Dub',
          domain: 'dub.co',
          authType: 'oauth2',
          difficulty: 'Moderate',
          provenance: 'agent_generated',
          runState: 'complete',
          partial: false,
          rated: true,
          pagesRead: 3,
          claimsExtracted: 8,
          updatedAt: '2026-12-22T00:00:00.000Z',
        },
      ],
      [
        {
          slug: 'good-app',
          useCaseKey: 'public_narrow',
          appName: 'Good App',
          domain: 'good.example',
          authType: 'oauth2',
          difficulty: 'Moderate',
          provenance: 'human_verified',
          reviewedBy: 'Reviewer',
          reviewedAt: '2026-12-22',
          runState: 'complete',
          partial: false,
          rated: true,
          pagesRead: 3,
          claimsExtracted: 10,
          updatedAt: '2026-12-22T00:00:00.000Z',
        },
      ]
    );

    expect(merged.counts).toEqual({
      total: 5,
      rated: 2, // good-app + dub only!
      partialOrUnrated: 1, // partial-app
      failed: 1, // failed-app
      humanVerified: 1, // good-app (has reviewedBy + reviewedAt)
      agentGenerated: 3, // partial-app, failed-app, dub
      notYetInvestigated: 1, // fresh-app
    });

    const dub = merged.apps.find((a) => a.slug === 'dub');
    expect(dub?.domain).toBe('dub.co');
    expect(dub?.website).toBe('https://dub.co');

    const failedEntry = merged.apps.find((a) => a.slug === 'failed-app');
    expect(failedEntry?.difficulty).toBeNull();
    expect(failedEntry?.rated).toBe(false);

    const goodEntry = merged.apps.find((a) => a.slug === 'good-app');
    expect(goodEntry?.difficulty).toBe('Moderate');
    expect(goodEntry?.rated).toBe(true);
    expect(goodEntry?.status).toBe('human_verified');
  });
});
