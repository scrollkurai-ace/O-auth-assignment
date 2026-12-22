import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { shouldOverwriteGuide, resolveEffectiveProvenance } from '@/lib/db';
import { mergeDirectoryEntries } from '@/lib/directory';
import { defaultFalseGates, emptyGateEvidence, isGuideRated } from '@/lib/rubric';
import { DEFAULT_USE_CASE, GuideSchema, READINESS_RUNG_META, makeUseCaseKey, type Guide, type SeedApp } from '@/lib/schema';
import { GuideDetailView } from '@/components/GuideDetailView';

/**
 * Simulates the pre-fix Instagram row stored in Supabase:
 * difficulty='Easy', pagesRead=0, no runState, no rated field, no reviewedBy/reviewedAt.
 */
function makePreFixInstagramGuide(): Guide {
  const now = '2026-12-22T14:00:00.000Z';
  const rawPreFix = {
    version: '1.0',
    slug: 'instagram',
    appName: 'Instagram',
    useCase: DEFAULT_USE_CASE,
    useCaseKey: makeUseCaseKey(DEFAULT_USE_CASE),
    provenance: 'agent_generated',
    generatedAt: now,
    verdictCard: {
      appName: 'Instagram',
      slug: 'instagram',
      canonicalUrl: 'https://instagram.com',
      developerPortalUrl: 'https://instagram.com',
      authType: 'oauth2',
      shortCircuited: false,
      shortCircuitReason: null,
      difficulty: 'Easy',
      triggeredGates: [],
      scoringRationale: ['Easy: score 0'],
      gates: { ...defaultFalseGates(), self_serve_signup: true },
      gateEvidence: emptyGateEvidence('ev-unknown-1'),
      ladder: (['L1_TEST', 'L2_PILOT', 'L3_PRODUCTION', 'L4_SCALE'] as const).map((id) => ({
        id,
        title: READINESS_RUNG_META[id].title,
        definition: READINESS_RUNG_META[id].definition,
        status: 'unknown',
        difficulty: 'Easy',
        summary: 'Unconfirmed',
        blockers: [],
        prerequisites: [],
        claimIds: ['ev-unknown-1'],
      })),
      timeModel: {
        handsOnEffort: { min: null, max: null, unit: null, display: 'Not published', basis: 'Fallback', published: false, claimIds: [] },
        providerReviewWait: { min: null, max: null, unit: null, display: 'Not published', basis: 'Fallback', published: false, claimIds: [] },
        likelyCalendarTime: { min: null, max: null, unit: null, display: 'Not published', basis: 'Fallback', published: false, claimIds: [] },
      },
      costs: { summary: 'Unknown', tiers: [], claimIds: [] },
      biggestBlocker: 'Incomplete run',
      nextAction: 'Check docs',
      lastChecked: now,
      summary: 'LLM JSON failed schema validation',
      claimIds: ['ev-unknown-1'],
    },
    conceptClarification: {
      provider_oauth_app: 'App',
      integration: 'Int',
      user_connection: 'Conn',
      managed_oauth_app: 'Mgr',
    },
    managedAuthCheck: {
      provider: 'composio',
      status: 'available',
      docsUrl: 'https://docs.composio.dev/toolkits/managed-auth',
      toolkitSlug: 'instagram',
      managedAuthNote: 'Old scrape',
      pros: [],
      cons: [],
      tradeoffs: [],
      claimIds: ['ev-unknown-1'],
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
        pagesRead: 0,
        pagesBlocked: 0,
        claimsExtracted: 0,
        excerptsVerified: 0,
        excerptsFailed: 0,
        judgeSupported: 0,
        judgeDowngraded: 0,
        probesRun: 1,
        probeErrors: 0,
        durationMs: 1200,
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: null,
        modelUsed: 'gemini-3.5-flash-lite',
        partial: true,
        partialReasons: ['Synthesis fallback: LLM JSON failed schema validation'],
      },
    },
    sources: [],
    evidence: [
      {
        id: 'ev-unknown-1',
        tag: 'UNKNOWN',
        claim: 'No docs fetched.',
        excerpt: null,
        sourceUrl: null,
        sourceTitle: null,
        retrievedAt: now,
        reasoning: null,
        howToVerify: 'Check developer portal.',
      },
    ],
  };

  return GuideSchema.parse(rawPreFix);
}

describe('Phase 2G Precondition: pre-fix Instagram row handling', () => {
  it('renders Not rated in GuideDetailView, is not counted as rated, and can be overwritten', () => {
    const preFix = makePreFixInstagramGuide();
    expect(preFix.verdictCard.runState).toBeUndefined();
    expect(preFix.verdictCard.difficulty).toBe('Easy');
    expect(preFix.verificationLedger.stats.pagesRead).toBe(0);

    // 1. Not rated in rubric check
    expect(isGuideRated(preFix)).toBe(false);

    // 2. Renders Not rated in UI (no Easy badge, no consumer homepage developer portal link)
    const html = renderToStaticMarkup(
      React.createElement(GuideDetailView, {
        initialGuide: preFix,
        source: 'db',
      })
    );
    expect(html).toContain('Not rated');
    expect(html).toContain('No verdict was issued');
    expect(html).not.toContain('href="https://instagram.com"');

    // 3. Not counted as rated in directory
    const seed: SeedApp = {
      slug: 'instagram',
      name: 'Instagram',
      category: 'Social',
      website: 'https://instagram.com',
      tier: 'library',
      status: 'not_yet_investigated',
    };
    const merged = mergeDirectoryEntries(
      [seed],
      [
        {
          slug: 'instagram',
          useCaseKey: preFix.useCaseKey,
          appName: preFix.appName,
          domain: 'instagram.com',
          authType: preFix.verdictCard.authType,
          difficulty: isGuideRated(preFix) ? preFix.verdictCard.difficulty : null,
          provenance: resolveEffectiveProvenance('agent_generated', preFix),
          reviewedBy: preFix.reviewedBy,
          reviewedAt: preFix.reviewedAt,
          runState: preFix.verdictCard.runState ?? (preFix.verificationLedger.stats.partial ? 'partial' : 'complete'),
          partial: Boolean(preFix.verificationLedger.stats.partial || !isGuideRated(preFix)),
          rated: isGuideRated(preFix),
          pagesRead: preFix.verificationLedger.stats.pagesRead,
          claimsExtracted: preFix.verificationLedger.stats.claimsExtracted,
          updatedAt: preFix.generatedAt,
        },
      ],
      []
    );
    expect(merged.counts.rated).toBe(0);
    expect(merged.counts.partialOrUnrated).toBe(1);
    expect(merged.apps[0].difficulty).toBeNull();
    expect(merged.apps[0].rated).toBe(false);

    // 4. Can be overwritten by both a complete run and an updated honest Not rated run
    const updatedUnrated: Guide = {
      ...preFix,
      verdictCard: { ...preFix.verdictCard, runState: 'failed', rated: false, difficulty: null, score: null },
    };
    expect(shouldOverwriteGuide(preFix, updatedUnrated)).toBe(true);
  });
});
