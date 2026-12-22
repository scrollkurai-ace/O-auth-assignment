import type {
  AuthType,
  BooleanGates,
  DifficultyTier,
  GateKey,
  Guide,
  ReadinessRung,
  UseCaseContext,
} from './schema';
import { READINESS_RUNG_META } from './schema';

export interface RubricResult {
  difficulty: DifficultyTier;
  triggeredGates: GateKey[];
  rationale: string[];
  score: number;
}

export const GATE_LABELS: Record<GateKey, string> = {
  self_serve_signup: 'Self-serve signup',
  domain_or_business_verification: 'Domain / business verification',
  manual_review: 'Manual provider review',
  demo_video: 'Demo video required',
  security_assessment: 'Security assessment (e.g. CASA)',
  partner_or_contract_gate: 'Partner / contract gate',
  paid_account_required: 'Paid account required',
  enterprise_admin_consent: 'Enterprise admin consent',
  no_public_access: 'No public API access',
};

/**
 * Deterministic scoring rubric.
 * Always computed in code from explicit boolean gates + authType.
 * Never delegates difficulty classification to an LLM.
 */
export function computeDifficulty(
  gates: BooleanGates,
  authType: AuthType = 'oauth2'
): RubricResult {
  const triggeredGates: GateKey[] = [];
  const rationale: string[] = [];

  if (gates.no_public_access) triggeredGates.push('no_public_access');
  if (gates.partner_or_contract_gate) triggeredGates.push('partner_or_contract_gate');
  if (gates.security_assessment) triggeredGates.push('security_assessment');
  if (gates.manual_review) triggeredGates.push('manual_review');
  if (gates.demo_video) triggeredGates.push('demo_video');
  if (gates.domain_or_business_verification) triggeredGates.push('domain_or_business_verification');
  if (gates.paid_account_required) triggeredGates.push('paid_account_required');
  if (gates.enterprise_admin_consent) triggeredGates.push('enterprise_admin_consent');
  if (!gates.self_serve_signup) {
    // Track absence of self-serve signup explicitly in rationale
    rationale.push('self_serve_signup is false: cannot register a Provider OAuth App via self-serve portal.');
  }

  // Weighted transparency score (informational alongside rule tier)
  let score = 0;
  if (gates.no_public_access || authType === 'no_public_api') score += 100;
  if (gates.partner_or_contract_gate || authType === 'partner_only') score += 80;
  if (!gates.self_serve_signup) score += 40;
  if (gates.security_assessment) score += 40;
  if (gates.manual_review) score += 20;
  if (gates.demo_video) score += 15;
  if (gates.domain_or_business_verification) score += 15;
  if (gates.enterprise_admin_consent) score += 10;
  if (gates.paid_account_required) score += 10;

  // Hard deterministic tier precedence
  if (gates.no_public_access || authType === 'no_public_api') {
    if (!triggeredGates.includes('no_public_access')) {
      triggeredGates.push('no_public_access');
    }
    rationale.push('Gated: no_public_access or authType=no_public_api blocks external authorization.');
    return { difficulty: 'Gated', triggeredGates, rationale, score };
  }

  if (gates.partner_or_contract_gate || authType === 'partner_only') {
    if (!triggeredGates.includes('partner_or_contract_gate')) {
      triggeredGates.push('partner_or_contract_gate');
    }
    rationale.push('Gated: partner_or_contract_gate or authType=partner_only requires approval/contract before access.');
    return { difficulty: 'Gated', triggeredGates, rationale, score };
  }

  if (!gates.self_serve_signup) {
    rationale.push('Gated: self_serve_signup is unavailable, blocking independent setup.');
    return { difficulty: 'Gated', triggeredGates, rationale, score };
  }

  const heavyReviewCombo =
    gates.manual_review &&
    gates.demo_video &&
    gates.domain_or_business_verification;

  if (gates.security_assessment || heavyReviewCombo) {
    if (gates.security_assessment) {
      rationale.push('Hard: security_assessment (e.g., CASA / third-party audit) is required.');
    }
    if (heavyReviewCombo) {
      rationale.push('Hard: combined manual_review + demo_video + domain_or_business_verification review stack.');
    }
    return { difficulty: 'Hard', triggeredGates, rationale, score };
  }

  const moderateGates: GateKey[] = [
    'manual_review',
    'demo_video',
    'domain_or_business_verification',
    'paid_account_required',
    'enterprise_admin_consent',
  ];
  const hitModerate = moderateGates.filter((g) => gates[g]);
  if (hitModerate.length > 0) {
    rationale.push(`Moderate: friction gates active (${hitModerate.join(', ')}).`);
    return { difficulty: 'Moderate', triggeredGates, rationale, score };
  }

  if (authType === 'api_key_only') {
    rationale.push('Instant: self_serve_signup=true, zero review/verification gates, and API-key-only auth (no OAuth app review flow).');
    return { difficulty: 'Instant', triggeredGates, rationale, score };
  }

  rationale.push('Easy: self_serve_signup=true with zero verification, review, audit, or partner gates.');
  return { difficulty: 'Easy', triggeredGates, rationale, score };
}

/**
 * Deterministic Readiness Ladder invariant:
 * If L3_PRODUCTION is blocked, L4_SCALE cannot be reported as ready.
 * Caps L4_SCALE to "blocked" with an explicit explanatory note without mutating input.
 */
export function enforceLadderInvariant(ladder: ReadinessRung[]): ReadinessRung[] {
  const l3 = ladder.find((r) => r.id === 'L3_PRODUCTION');
  if (!l3 || l3.status !== 'blocked') {
    return ladder.map((r) => ({ ...r }));
  }
  const capNote = 'Capped by L3 Production blocker';
  return ladder.map((r) => {
    if (r.id === 'L4_SCALE' && r.status === 'ready') {
      const hasNote =
        r.summary.includes(capNote) || r.blockers.some((b) => b.includes(capNote));
      return {
        ...r,
        status: 'blocked' as const,
        summary: hasNote ? r.summary : `${r.summary} (${capNote}.)`,
        blockers: hasNote ? r.blockers : [capNote, ...r.blockers],
      };
    }
    return { ...r };
  });
}

export interface UseCaseEvaluation {
  effectiveGates: BooleanGates;
  rubric: RubricResult;
  ladder: ReadinessRung[];
  adjustmentNotes: string[];
}

/**
 * Re-evaluates gates, difficulty, and L1-L4 readiness when toggling
 * internal vs. public audience or narrow vs. restricted scope tier.
 * Never mutates the original base gates stored in the guide.
 */
export function evaluateForUseCase(
  baseGates: BooleanGates,
  authType: AuthType,
  baseLadder: ReadinessRung[],
  useCase: Pick<UseCaseContext, 'audience' | 'scopeTier'>,
  restrictedGatesDelta: GateKey[] = []
): UseCaseEvaluation {
  const effectiveGates: BooleanGates = { ...baseGates };
  const adjustmentNotes: string[] = [];

  if (useCase.audience === 'internal') {
    if (effectiveGates.manual_review) {
      effectiveGates.manual_review = false;
      adjustmentNotes.push(
        'Internal audience: public marketplace/external manual review waived for single-org internal use.'
      );
    }
    if (effectiveGates.demo_video) {
      effectiveGates.demo_video = false;
      adjustmentNotes.push(
        'Internal audience: external reviewer demo video waived when only internal users authorize.'
      );
    }
    if (effectiveGates.security_assessment) {
      effectiveGates.security_assessment = false;
      adjustmentNotes.push(
        'Internal audience: third-party public-app security assessment typically does not apply to internal-only apps (confirm with provider policy).'
      );
    }
    if (effectiveGates.domain_or_business_verification) {
      effectiveGates.domain_or_business_verification = false;
      adjustmentNotes.push(
        'Internal audience: public brand/domain verification is usually relaxed for internal workspace apps.'
      );
    }
  } else {
    adjustmentNotes.push(
      'Public multi-tenant audience: full external user verification, review, and listing gates apply.'
    );
  }

  if (useCase.scopeTier === 'restricted') {
    for (const gate of restrictedGatesDelta) {
      if (!effectiveGates[gate] && useCase.audience === 'public') {
        effectiveGates[gate] = true;
        adjustmentNotes.push(
          `Restricted scopes: enables ${GATE_LABELS[gate]} for public production access.`
        );
      }
    }
  } else if (restrictedGatesDelta.length > 0 && useCase.scopeTier === 'narrow') {
    for (const gate of restrictedGatesDelta) {
      if (effectiveGates[gate] && gate !== 'no_public_access' && gate !== 'partner_or_contract_gate') {
        effectiveGates[gate] = false;
        adjustmentNotes.push(
          `Narrow scopes: ${GATE_LABELS[gate]} only applies if requesting restricted/sensitive scopes.`
        );
      }
    }
  }

  const rubric = computeDifficulty(effectiveGates, authType);

  const ladder: ReadinessRung[] = baseLadder.map((rung) => {
    const baseMeta = READINESS_RUNG_META[rung.id];
    if (authType === 'no_public_api') {
      return {
        ...rung,
        definition: baseMeta.definition,
        status: 'blocked',
        difficulty: 'Gated',
      };
    }
    if (authType === 'api_key_only') {
      return {
        ...rung,
        definition: baseMeta.definition,
        status: rung.id === 'L1_TEST' ? 'ready' : rung.status,
        difficulty: rung.id === 'L4_SCALE' ? rung.difficulty : rubric.difficulty,
      };
    }
    if (useCase.audience === 'internal') {
      if (rung.id === 'L3_PRODUCTION') {
        return {
          ...rung,
          definition: baseMeta.definition,
          status: 'not_applicable',
          summary: `${rung.summary} (Not required for internal single-org deployment.)`,
        };
      }
      if (rung.id === 'L1_TEST' || rung.id === 'L2_PILOT') {
        return {
          ...rung,
          definition: baseMeta.definition,
          difficulty: effectiveGates.partner_or_contract_gate || effectiveGates.no_public_access ? 'Gated' : 'Easy',
        };
      }
    }
    if (rung.id === 'L3_PRODUCTION' || rung.id === 'L4_SCALE') {
      return {
        ...rung,
        definition: baseMeta.definition,
        difficulty: rubric.difficulty,
      };
    }
    return { ...rung, definition: baseMeta.definition };
  });

  return {
    effectiveGates,
    rubric,
    ladder: enforceLadderInvariant(ladder),
    adjustmentNotes,
  };
}

export interface IntegrityReport {
  valid: boolean;
  missingClaimIds: string[];
  uncitedSections: string[];
  agentDoneWithoutProof: number[];
}

/**
 * Verifies every claimId referenced anywhere in a Guide exists in guide.evidence[].
 * Flags missing references and uncited requirements rather than silently passing.
 */
export function checkClaimIntegrity(guide: Guide): IntegrityReport {
  const knownIds = new Set(guide.evidence.map((e) => e.id));
  const missingSet = new Set<string>();
  const uncitedSections: string[] = [];
  const agentDoneWithoutProof: number[] = [];

  const checkIds = (ids: string[], label: string, requireNonEmpty = true) => {
    if (requireNonEmpty && ids.length === 0) {
      uncitedSections.push(label);
    }
    for (const id of ids) {
      if (!knownIds.has(id)) {
        missingSet.add(`${label}:${id}`);
      }
    }
  };

  checkIds(guide.verdictCard.claimIds, 'verdictCard');
  checkIds(guide.verdictCard.costs.claimIds, 'verdictCard.costs');
  checkIds(guide.verdictCard.timeModel.handsOnEffort.claimIds, 'timeModel.handsOnEffort', false);
  checkIds(guide.verdictCard.timeModel.providerReviewWait.claimIds, 'timeModel.providerReviewWait', false);
  checkIds(guide.verdictCard.timeModel.likelyCalendarTime.claimIds, 'timeModel.likelyCalendarTime', false);

  for (const [gate, ev] of Object.entries(guide.verdictCard.gateEvidence)) {
    checkIds(ev.claimIds, `gateEvidence.${gate}`, ev.status === 'confirmed');
  }

  for (const rung of guide.verdictCard.ladder) {
    checkIds(rung.claimIds, `ladder.${rung.id}`);
  }

  checkIds(guide.managedAuthCheck.claimIds, 'managedAuthCheck');

  for (const prereq of guide.prerequisites) {
    checkIds(prereq.claimIds, `prerequisites.${prereq.id}`);
  }

  for (const step of guide.steps) {
    checkIds(step.claimIds, `steps.${step.number}`);
    if (step.owner === 'AGENT_DONE' && (!step.ownerProof || !step.ownerProof.trim())) {
      agentDoneWithoutProof.push(step.number);
    }
  }

  for (const gotcha of guide.gotchas) {
    checkIds(gotcha.claimIds, `gotchas.${gotcha.id}`);
  }

  return {
    valid:
      missingSet.size === 0 &&
      agentDoneWithoutProof.length === 0,
    missingClaimIds: Array.from(missingSet),
    uncitedSections,
    agentDoneWithoutProof,
  };
}

/**
 * Helper to create a clean empty/unknown gate evidence map.
 */
export function emptyGateEvidence(defaultClaimId: string) {
  const mk = () => ({
    value: null as boolean | null,
    status: 'unknown' as const,
    claimIds: [defaultClaimId],
    note: 'Not confirmed in official docs; verify in provider developer portal.',
  });
  return {
    self_serve_signup: mk(),
    domain_or_business_verification: mk(),
    manual_review: mk(),
    demo_video: mk(),
    security_assessment: mk(),
    partner_or_contract_gate: mk(),
    paid_account_required: mk(),
    enterprise_admin_consent: mk(),
    no_public_access: mk(),
  };
}

export function defaultFalseGates(): BooleanGates {
  return {
    self_serve_signup: false,
    domain_or_business_verification: false,
    manual_review: false,
    demo_video: false,
    security_assessment: false,
    partner_or_contract_gate: false,
    paid_account_required: false,
    enterprise_admin_consent: false,
    no_public_access: false,
  };
}
