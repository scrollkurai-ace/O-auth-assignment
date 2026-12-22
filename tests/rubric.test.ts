import { describe, expect, it } from 'vitest';
import { computeDifficulty, defaultFalseGates, evaluateForUseCase } from '@/lib/rubric';
import { READINESS_RUNG_META, type BooleanGates, type ReadinessRung } from '@/lib/schema';

function makeLadder(): ReadinessRung[] {
  return (['L1_TEST', 'L2_PILOT', 'L3_PRODUCTION', 'L4_SCALE'] as const).map((id) => ({
    id,
    title: READINESS_RUNG_META[id].title,
    definition: READINESS_RUNG_META[id].definition,
    status: 'conditional',
    difficulty: 'Easy',
    summary: `Summary for ${id}`,
    blockers: [],
    prerequisites: [],
    claimIds: ['ev-1'],
  }));
}

function gates(overrides: Partial<BooleanGates> = {}): BooleanGates {
  return {
    ...defaultFalseGates(),
    self_serve_signup: true,
    ...overrides,
  };
}

describe('computeDifficulty', () => {
  it('scores Instant for self-serve api_key_only with zero friction gates (e.g. Postmark)', () => {
    const res = computeDifficulty(gates(), 'api_key_only');
    expect(res.difficulty).toBe('Instant');
    expect(res.triggeredGates).toEqual([]);
    expect(res.score).toBe(0);
    expect(res.rationale.some((r) => r.includes('Instant'))).toBe(true);
  });

  it('scores Easy for self-serve OAuth2 with zero review/verification gates (e.g. GitHub OAuth app baseline)', () => {
    const res = computeDifficulty(gates(), 'oauth2');
    expect(res.difficulty).toBe('Easy');
    expect(res.triggeredGates).toEqual([]);
    expect(res.score).toBe(0);
    expect(res.rationale.some((r) => r.includes('Easy'))).toBe(true);
  });

  it('scores Moderate when individual friction gates apply (e.g. Slack/GitHub marketplace review)', () => {
    const r1 = computeDifficulty(gates({ manual_review: true }), 'oauth2');
    expect(r1.difficulty).toBe('Moderate');
    expect(r1.triggeredGates).toEqual(['manual_review']);
    expect(r1.score).toBe(20);

    const r2 = computeDifficulty(
      gates({ domain_or_business_verification: true, paid_account_required: true }),
      'oauth2'
    );
    expect(r2.difficulty).toBe('Moderate');
    expect(r2.triggeredGates).toContain('domain_or_business_verification');
    expect(r2.triggeredGates).toContain('paid_account_required');
  });

  it('scores Hard when security_assessment is true (e.g. Gmail restricted scopes CASA)', () => {
    const res = computeDifficulty(
      gates({
        security_assessment: true,
        manual_review: true,
        demo_video: true,
        domain_or_business_verification: true,
      }),
      'oauth2'
    );
    expect(res.difficulty).toBe('Hard');
    expect(res.triggeredGates).toContain('security_assessment');
    expect(res.triggeredGates).toContain('manual_review');
    expect(res.triggeredGates).toContain('demo_video');
    expect(res.triggeredGates).toContain('domain_or_business_verification');
    expect(res.rationale.some((r) => r.includes('security_assessment'))).toBe(true);
  });

  it('scores Hard for heavy review combo (manual_review + demo_video + domain_or_business_verification) even without security_assessment', () => {
    const res = computeDifficulty(
      gates({
        manual_review: true,
        demo_video: true,
        domain_or_business_verification: true,
      }),
      'oauth2'
    );
    expect(res.difficulty).toBe('Hard');
    expect(res.rationale.some((r) => r.includes('heavy') || r.includes('combined'))).toBe(true);
  });

  it('scores Gated for no_public_access, partner_or_contract_gate, missing self_serve_signup, and corresponding authTypes', () => {
    const noPub = computeDifficulty(gates({ no_public_access: true }), 'oauth2');
    expect(noPub.difficulty).toBe('Gated');
    expect(noPub.triggeredGates).toContain('no_public_access');

    const noPubAuth = computeDifficulty(gates(), 'no_public_api');
    expect(noPubAuth.difficulty).toBe('Gated');
    expect(noPubAuthAuthIncludes(noPubAuth.triggeredGates, 'no_public_access')).toBe(true);

    const partner = computeDifficulty(gates({ partner_or_contract_gate: true }), 'oauth2');
    expect(partner.difficulty).toBe('Gated');
    expect(partner.triggeredGates).toContain('partner_or_contract_gate');

    const partnerAuth = computeDifficulty(gates(), 'partner_only');
    expect(partnerAuth.difficulty).toBe('Gated');
    expect(partnerAuth.triggeredGates).toContain('partner_or_contract_gate');

    const noSelfServe = computeDifficulty(gates({ self_serve_signup: false }), 'oauth2');
    expect(noSelfServe.difficulty).toBe('Gated');
    expect(noSelfServe.rationale.some((r) => r.includes('self_serve_signup'))).toBe(true);
  });
});

function noPubAuthAuthIncludes(list: string[], key: string): boolean {
  return list.includes(key);
}

describe('evaluateForUseCase', () => {
  it('Gmail-like: public+narrow is Moderate/Easy, public+restricted jumps to Hard via restrictedGatesDelta, internal waives review gates', () => {
    const baseGates = gates({
      domain_or_business_verification: true,
      manual_review: true,
      demo_video: false,
      security_assessment: false,
    });
    const restrictedDelta = ['demo_video', 'security_assessment'] as const;

    const pubNarrow = evaluateForUseCase(
      baseGates,
      'oauth2',
      makeLadder(),
      { audience: 'public', scopeTier: 'narrow' },
      [...restrictedDelta]
    );
    expect(pubNarrow.rubric.difficulty).toBe('Moderate');

    const pubRestricted = evaluateForUseCase(
      baseGates,
      'oauth2',
      makeLadder(),
      { audience: 'public', scopeTier: 'restricted' },
      [...restrictedDelta]
    );
    expect(pubRestricted.rubric.difficulty).toBe('Hard');
    expect(pubRestricted.effectiveGates.security_assessment).toBe(true);
    expect(pubRestricted.effectiveGates.demo_video).toBe(true);
    expect(pubRestricted.ladder.find((r) => r.id === 'L3_PRODUCTION')?.difficulty).toBe('Hard');

    const internalRestricted = evaluateForUseCase(
      baseGates,
      'oauth2',
      makeLadder(),
      { audience: 'internal', scopeTier: 'restricted' },
      [...restrictedDelta]
    );
    expect(internalRestricted.rubric.difficulty).toBe('Easy');
    expect(internalRestricted.ladder.find((r) => r.id === 'L3_PRODUCTION')?.status).toBe('not_applicable');
    expect(internalRestricted.adjustmentNotes.length).toBeGreaterThan(0);

    // Ensure original baseGates was not mutated
    expect(baseGates.security_assessment).toBe(false);
    expect(baseGates.manual_review).toBe(true);
  });

  it('Slack-like: manual_review waived for internal single-org while keeping public Moderate', () => {
    const slackGates = gates({
      manual_review: true,
      enterprise_admin_consent: true,
    });
    const pub = evaluateForUseCase(slackGates, 'oauth2', makeLadder(), {
      audience: 'public',
      scopeTier: 'narrow',
    });
    expect(pub.rubric.difficulty).toBe('Moderate');

    const internal = evaluateForUseCase(slackGates, 'oauth2', makeLadder(), {
      audience: 'internal',
      scopeTier: 'narrow',
    });
    expect(internal.effectiveGates.manual_review).toBe(false);
    expect(internal.effectiveGates.enterprise_admin_consent).toBe(true);
    expect(internal.ladder.find((r) => r.id === 'L1_TEST')?.difficulty).toBe('Easy');
  });

  it('LinkedIn-like: partner_or_contract_gate stays Gated even for internal audience', () => {
    const linkedinGates = gates({
      partner_or_contract_gate: true,
      manual_review: true,
    });
    const internal = evaluateForUseCase(linkedinGates, 'oauth2', makeLadder(), {
      audience: 'internal',
      scopeTier: 'restricted',
    });
    expect(internal.rubric.difficulty).toBe('Gated');
    expect(internal.ladder.find((r) => r.id === 'L1_TEST')?.difficulty).toBe('Gated');
  });

  it('Postmark-like: api_key_only stays Instant and preserves base ladder L1_TEST status without forcing ready', () => {
    const postmark = evaluateForUseCase(gates(), 'api_key_only', makeLadder(), {
      audience: 'public',
      scopeTier: 'narrow',
    });
    expect(postmark.rubric.difficulty).toBe('Instant');
    expect(postmark.ladder.find((r) => r.id === 'L1_TEST')?.status).toBe('conditional');
  });

  it('drops non-hard gates in restrictedGatesDelta when scopeTier is narrow', () => {
    const base = gates({ security_assessment: true, manual_review: true });
    const narrow = evaluateForUseCase(
      base,
      'oauth2',
      makeLadder(),
      { audience: 'public', scopeTier: 'narrow' },
      ['security_assessment']
    );
    expect(narrow.effectiveGates.security_assessment).toBe(false);
    expect(narrow.rubric.difficulty).toBe('Moderate');
  });
});
