import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const mockGenerateJson = vi.fn();

vi.mock('@/lib/pipeline/llm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/pipeline/llm')>();
  return {
    ...actual,
    isLlmConfigured: () => true,
    generateJson: (...args: unknown[]) => mockGenerateJson(...args),
  };
});

import { verifyExcerptInText } from '@/lib/pipeline/verify';
import {
  failsGenericGateGuard,
  judgeGateAssessments,
  selectBestOfficialClaimsForGate,
} from '@/lib/pipeline/synthesize';
import {
  computeDifficulty,
  defaultFalseGates,
  defaultUnknownGates,
  emptyGateEvidence,
  formatDifficultyLabel,
} from '@/lib/rubric';
import { guideToMarkdown } from '@/lib/markdown';
import {
  DEFAULT_USE_CASE,
  READINESS_RUNG_META,
  makeUseCaseKey,
  type EvidenceItem,
  type GateEvidenceMap,
  type Guide,
} from '@/lib/schema';
import { GuideDetailView } from '@/components/GuideDetailView';

const NOW = '2026-12-23T05:00:00.000Z';

function officialEv(
  id: string,
  claim: string,
  excerpt: string,
  sourceUrl: string
): EvidenceItem {
  return {
    id,
    tag: 'OFFICIAL',
    claim,
    excerpt,
    sourceUrl,
    sourceTitle: 'Official Docs',
    retrievedAt: NOW,
    verification: { excerptMatched: true, judgeSupported: true, verifiedAt: NOW },
    reasoning: null,
    howToVerify: null,
  };
}

function probeEv(id: string, claim: string, excerpt: string, sourceUrl: string): EvidenceItem {
  return {
    id,
    tag: 'TESTED',
    claim,
    excerpt,
    sourceUrl,
    sourceTitle: 'Probe',
    retrievedAt: NOW,
    reasoning: null,
    howToVerify: null,
  };
}

describe('Per-gate excerpt judge, OFFICIAL vs probe selection, contraction/backtick matching & At-least ratings', () => {
  afterEach(() => {
    mockGenerateJson.mockReset();
  });

  it('normalizes unambiguous contractions and markdown backticks without weakening mismatch rejection', () => {
    const instagramPage =
      'You\u2019re required to connect your app to a business that has completed Business Verification before you can publish your app.';
    const instagramExcerpt =
      'You are required to connect your app to a business that has completed Business Verification before you can publish your app.';
    expect(verifyExcerptInText(instagramExcerpt, instagramPage)).toBe(true);

    // Altered requirement must still fail
    expect(
      verifyExcerptInText(
        'You are required to connect your app to a business and pay $500 before publishing.',
        instagramPage
      )
    ).toBe(false);

    const linearMd =
      'Authorization code | `user` or `app` | 24 hours by default | Exchange the refresh token for a new token pair.';
    const linearExcerpt =
      'Authorization code | user or app | 24 hours by default | Exchange the refresh token for a new token pair.';
    expect(verifyExcerptInText(linearExcerpt, linearMd)).toBe(true);

    // Altered lifetime must still fail
    expect(
      verifyExcerptInText(
        'Authorization code | user or app | 48 hours by default | Exchange the refresh token for a new token pair.',
        linearMd
      )
    ).toBe(false);
  });

  it('Linear case: "supports OAuth2" never confirms self_serve_signup=true or no_public_access=false', async () => {
    const linearExcerpt =
      "Linear supports OAuth2 authentication, which is recommended if you're building applications to integrate with Linear.";
    expect(failsGenericGateGuard('self_serve_signup', true, linearExcerpt)).toMatch(/does not prove self-serve/i);
    expect(failsGenericGateGuard('no_public_access', false, linearExcerpt)).toMatch(/does not prove public external/i);

    const ev1 = officialEv(
      'ev-1',
      'Linear supports OAuth2 authentication for building integrations.',
      linearExcerpt,
      'https://linear.app/developers/oauth-2-0-authentication.md'
    );

    const gateEvidence: GateEvidenceMap = emptyGateEvidence('ev-unknown');
    gateEvidence.self_serve_signup = {
      value: true,
      status: 'confirmed',
      claimIds: ['ev-1'],
      note: 'Supports OAuth2.',
    };
    gateEvidence.no_public_access = {
      value: false,
      status: 'confirmed',
      claimIds: ['ev-1'],
      note: 'Supports OAuth2.',
    };

    const result = await judgeGateAssessments({
      gateEvidence,
      evidence: [ev1],
      fallbackClaimId: 'ev-unknown',
    });

    // Rejected deterministically before even trusting LLM
    expect(mockGenerateJson).not.toHaveBeenCalled();
    expect(result.gates.self_serve_signup).toBeNull();
    expect(result.gateEvidence.self_serve_signup.status).toBe('unknown');
    expect(result.gateEvidence.self_serve_signup.value).toBeNull();
    expect(result.gates.no_public_access).toBeNull();
    expect(result.gateEvidence.no_public_access.status).toBe('unknown');
    expect(result.gateEvidence.no_public_access.value).toBeNull();
  });

  it('Instagram case: Business Verification excerpt confirms domain_or_business_verification=true and yields "At least Moderate"', async () => {
    const bvExcerpt =
      'You are required to connect your app to a business that has completed Business Verification before you can publish your app.';
    const ev1 = officialEv(
      'ev-1',
      'Your app must complete App Review before it can request permissions with Advanced Access from any app user and features with Advanced Access are active for all app users.',
      'Your app must complete App Review before it can request permissions with Advanced Access from any app user and features with Advanced Access are active for all app users.',
      'https://developers.facebook.com/documentation/instagram-platform/app-review'
    );
    const ev2 = officialEv(
      'ev-2',
      'Developers can create an app in the dashboard.',
      'Create an app from the App Dashboard to obtain your Instagram App ID and Secret.',
      'https://developers.facebook.com/documentation/instagram-platform/create-an-instagram-app'
    );
    const ev3 = officialEv(
      'ev-3',
      bvExcerpt,
      bvExcerpt,
      'https://developers.facebook.com/documentation/instagram-platform/create-an-instagram-app'
    );

    mockGenerateJson.mockResolvedValueOnce({
      data: {
        verdicts: [
          {
            gate: 'self_serve_signup',
            proves: true,
            supportingClaimIds: ['ev-2'],
            note: 'Directly states developers create an app from the dashboard.',
          },
          {
            gate: 'domain_or_business_verification',
            proves: true,
            supportingClaimIds: ['ev-3'],
            note: 'Explicitly requires Business Verification before publishing.',
          },
          {
            gate: 'manual_review',
            proves: true,
            supportingClaimIds: ['ev-1'],
            note: 'Explicitly requires App Review for Advanced Access.',
          },
          {
            gate: 'no_public_access',
            proves: false,
            supportingClaimIds: [],
            note: 'Check handled below.',
          },
        ],
      },
    });

    const gateEvidence: GateEvidenceMap = emptyGateEvidence('ev-unknown');
    gateEvidence.self_serve_signup = { value: true, status: 'confirmed', claimIds: ['ev-2'] };
    gateEvidence.domain_or_business_verification = { value: true, status: 'inferred', claimIds: ['ev-3'] };
    gateEvidence.manual_review = { value: true, status: 'confirmed', claimIds: ['ev-1'] };
    gateEvidence.no_public_access = { value: false, status: 'confirmed', claimIds: ['ev-1'] };

    const judged = await judgeGateAssessments({
      gateEvidence,
      evidence: [ev1, ev2, ev3],
      fallbackClaimId: 'ev-unknown',
    });

    expect(judged.gates.domain_or_business_verification).toBe(true);
    expect(judged.gateEvidence.domain_or_business_verification.status).toBe('confirmed');
    expect(judged.gateEvidence.domain_or_business_verification.claimIds).toEqual(['ev-3']);
    expect(judged.gates.manual_review).toBe(true);
    expect(judged.gates.self_serve_signup).toBe(true);
    expect(judged.gates.no_public_access).toBeNull();

    const rubric = computeDifficulty(judged.gates, 'oauth2', {
      pagesRead: 4,
      officialClaimCount: 3,
      hasRegistrationEvidence: true,
      hasProductionAccessEvidence: true,
    });
    expect(rubric.rated).toBe(true);
    expect(rubric.difficulty).toBe('Moderate');
    expect(rubric.isLowerBound).toBe(true);
    expect(formatDifficultyLabel(rubric.difficulty, rubric.isLowerBound)).toBe('At least Moderate');
    expect(rubric.unknownGates).toContain('demo_video');
    expect(rubric.unknownGates).toContain('security_assessment');
    expect(rubric.unknownGates).toContain('partner_or_contract_gate');
    expect(rubric.unknownGates).toContain('paid_account_required');
    expect(rubric.unknownGates).toContain('enterprise_admin_consent');
    expect(rubric.missingEvidence.length).toBe(rubric.unknownGates?.length);
  });

  it('prefers verified OFFICIAL claim over TESTED probe when assigning gate candidate claims', () => {
    const evDcr = officialEv(
      'ev-3',
      'Dynamic client registration for OAuth clients is unauthenticated and rate-limited to 20 registrations per hour per IP address.',
      'Unauthenticated (no API key). Rate-limited to 20 registrations per hour per IP address.',
      'https://example.com/docs/api-reference/oauth/register.md'
    );
    const probePortal = probeEv(
      'probe-4',
      'Developer portal responded publicly (HTTP 200).',
      'Portal returned HTTP 200 without an obvious login redirect or password form.',
      'https://example.com/docs/introduction'
    );

    const picked = selectBestOfficialClaimsForGate(
      'self_serve_signup',
      ['probe-4'],
      [evDcr, probePortal]
    );
    expect(picked).toEqual(['ev-3']);
    expect(picked).not.toContain('probe-4');
  });

  it('never lets unknown gates make an app look easier (Easy/Instant stay Not rated; Hard/Moderate show At least)', () => {
    // Easy with unknown gate -> Not rated
    const partialEasy = { ...defaultFalseGates(), self_serve_signup: true, demo_video: null };
    const rEasy = computeDifficulty(partialEasy, 'oauth2');
    expect(rEasy.rated).toBe(false);
    expect(rEasy.difficulty).toBeNull();
    expect(rEasy.isLowerBound).toBe(false);

    // Instant (api_key_only) with unknown paid_account_required -> Not rated
    const partialInstant = { ...defaultFalseGates(), self_serve_signup: true, paid_account_required: null };
    const rInstant = computeDifficulty(partialInstant, 'api_key_only');
    expect(rInstant.rated).toBe(false);
    expect(rInstant.difficulty).toBeNull();

    // Hard with unknown partner_or_contract_gate -> At least Hard
    const partialHard = {
      ...defaultFalseGates(),
      self_serve_signup: true,
      security_assessment: true,
      partner_or_contract_gate: null,
    };
    const rHard = computeDifficulty(partialHard, 'oauth2');
    expect(rHard.rated).toBe(true);
    expect(rHard.difficulty).toBe('Hard');
    expect(rHard.isLowerBound).toBe(true);
    expect(rHard.unknownGates).toEqual(['partner_or_contract_gate']);
    expect(formatDifficultyLabel(rHard.difficulty, rHard.isLowerBound)).toBe('At least Hard');

    // Gated is ceiling -> isLowerBound false even with unknown gates
    const partialGated = { ...defaultUnknownGates(), no_public_access: true };
    const rGated = computeDifficulty(partialGated, 'oauth2');
    expect(rGated.rated).toBe(true);
    expect(rGated.difficulty).toBe('Gated');
    expect(rGated.isLowerBound).toBe(false);
  });

  it('fails closed when gate judge errors or skips, and renders "At least Moderate" with unknown gates in UI and Markdown', async () => {
    const ev = officialEv(
      'ev-1',
      'Create an OAuth app in the portal.',
      'Create an OAuth app in the developer portal to receive credentials.',
      'https://example.com/docs/oauth'
    );
    mockGenerateJson.mockRejectedValueOnce(new Error('timeout'));
    const ge: GateEvidenceMap = emptyGateEvidence('ev-unknown');
    ge.self_serve_signup = { value: true, status: 'confirmed', claimIds: ['ev-1'] };
    const skipped = await judgeGateAssessments({
      gateEvidence: ge,
      evidence: [ev],
      fallbackClaimId: 'ev-unknown',
    });
    expect(skipped.judgeSkipped).toBe(true);
    expect(skipped.gates.self_serve_signup).toBeNull();
    expect(skipped.gateEvidence.self_serve_signup.status).toBe('inferred');

    // UI + Markdown rendering of lower-bound rating
    const guide: Guide = {
      version: '1.0',
      slug: 'sample',
      appName: 'SampleApp',
      useCase: DEFAULT_USE_CASE,
      useCaseKey: makeUseCaseKey(DEFAULT_USE_CASE),
      provenance: 'agent_generated',
      reviewedBy: null,
      reviewedAt: null,
      generatedAt: NOW,
      verdictCard: {
        appName: 'SampleApp',
        slug: 'sample',
        canonicalUrl: 'https://example.com',
        developerPortalUrl: 'https://example.com/docs',
        authType: 'oauth2',
        shortCircuited: false,
        shortCircuitReason: null,
        runState: 'complete',
        rated: true,
        difficulty: 'Moderate',
        isLowerBound: true,
        unknownGates: ['demo_video', 'security_assessment'],
        score: 35,
        missingEvidence: ['Demo video required (unknown; could raise tier)'],
        triggeredGates: ['manual_review', 'domain_or_business_verification'],
        scoringRationale: ['At least Moderate: friction gates active (manual_review, domain_or_business_verification); unknown gates remain (demo_video, security_assessment).'],
        gates: {
          ...defaultFalseGates(),
          self_serve_signup: true,
          manual_review: true,
          domain_or_business_verification: true,
          demo_video: null,
          security_assessment: null,
        },
        gateEvidence: emptyGateEvidence('ev-1'),
        ladder: (['L1_TEST', 'L2_PILOT', 'L3_PRODUCTION', 'L4_SCALE'] as const).map((id) => ({
          id,
          title: READINESS_RUNG_META[id].title,
          definition: READINESS_RUNG_META[id].definition,
          status: 'conditional',
          difficulty: 'Moderate',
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
        biggestBlocker: 'App Review',
        nextAction: 'Verify demo video and security assessment requirements.',
        lastChecked: NOW,
        summary: 'Sample summary',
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
        claimIds: [],
        checkedAt: NOW,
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
          pagesRead: 2,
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
          durationMs: 1000,
          isStaticSnapshot: false,
          inputTokens: 100,
          outputTokens: 50,
          estimatedCostUsd: null,
          modelUsed: 'gemini-3.5-flash-lite',
          partial: false,
          partialReasons: [],
        },
      },
      sources: [],
      evidence: [ev],
    };

    const html = renderToStaticMarkup(
      React.createElement(GuideDetailView, { initialGuide: guide, source: 'db' })
    );
    expect(html).toContain('At least Moderate');
    expect(html).toContain('Unknown gates (could raise tier):');
    expect(html).toContain('Demo video required');
    expect(html).toContain('Security assessment (e.g. CASA)');

    const md = guideToMarkdown(guide);
    expect(md).toContain('**At least Moderate**');
    expect(md).toContain('Unknown Gates (could raise tier):');
    expect(md).toContain('Demo video required');
    expect(md).toContain('Security assessment (e.g. CASA)');
    expect(md).not.toMatch(/[\u2013\u2014]/);
  });
});
