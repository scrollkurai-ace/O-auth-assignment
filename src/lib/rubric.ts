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

export interface RatingEvidenceContext {
  pagesRead: number;
  officialClaimCount: number;
  hasRegistrationEvidence: boolean;
  hasProductionAccessEvidence: boolean;
  isShortCircuitedNonOAuth?: boolean;
}

export interface RubricResult {
  difficulty: DifficultyTier | null;
  rated: boolean;
  isLowerBound?: boolean;
  unknownGates?: GateKey[];
  triggeredGates: GateKey[];
  rationale: string[];
  missingEvidence: string[];
  score: number | null;
}

export function formatDifficultyLabel(
  difficulty: DifficultyTier | null | undefined,
  isLowerBound = false
): string {
  if (!difficulty) return 'Not rated';
  return isLowerBound ? `At least ${difficulty}` : difficulty;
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

const ALL_GATE_KEYS: GateKey[] = [
  'self_serve_signup',
  'domain_or_business_verification',
  'manual_review',
  'demo_video',
  'security_assessment',
  'partner_or_contract_gate',
  'paid_account_required',
  'enterprise_admin_consent',
  'no_public_access',
];

function unratedResult(
  rationale: string[],
  missingEvidence: string[],
  triggeredGates: GateKey[] = [],
  unknownGates: GateKey[] = []
): RubricResult {
  return {
    difficulty: null,
    rated: false,
    isLowerBound: false,
    unknownGates,
    triggeredGates,
    rationale,
    missingEvidence,
    score: null,
  };
}

/**
 * Deterministic scoring rubric.
 * Always computed in code from explicit tri-state gates (true | false | null),
 * authType, and verified official evidence coverage.
 * Returns difficulty=null ("Not rated") whenever registration/production evidence
 * is missing or when zero friction gates are confirmed and any gate remains unknown.
 * When registration and production path are proven with confirmed friction gates
 * (Moderate or Hard) while other gates remain unknown, returns a lower-bound rating
 * (`isLowerBound: true`, rendered as "At least <level>") and lists all unknown gates.
 * An unknown gate NEVER makes an app look easier.
 */
export function computeDifficulty(
  gates: BooleanGates,
  authType: AuthType = 'oauth2',
  evidenceContext?: RatingEvidenceContext
): RubricResult {
  const triggeredGates: GateKey[] = [];
  const rationale: string[] = [];
  const missingEvidence: string[] = [];
  const unknownGates = ALL_GATE_KEYS.filter((g) => gates[g] === null);

  if (gates.no_public_access === true) triggeredGates.push('no_public_access');
  if (gates.partner_or_contract_gate === true) triggeredGates.push('partner_or_contract_gate');
  if (gates.security_assessment === true) triggeredGates.push('security_assessment');
  if (gates.manual_review === true) triggeredGates.push('manual_review');
  if (gates.demo_video === true) triggeredGates.push('demo_video');
  if (gates.domain_or_business_verification === true) {
    triggeredGates.push('domain_or_business_verification');
  }
  if (gates.paid_account_required === true) triggeredGates.push('paid_account_required');
  if (gates.enterprise_admin_consent === true) triggeredGates.push('enterprise_admin_consent');

  if (authType === 'unknown') {
    missingEvidence.push('Authentication mechanism (OAuth 2.0, OAuth 1.0a, API key, partner-only, or no public API)');
    rationale.push('Not rated: authentication mechanism could not be verified from official docs or discovery probes.');
    return unratedResult(rationale, missingEvidence, triggeredGates, unknownGates);
  }

  if (evidenceContext) {
    if (evidenceContext.pagesRead <= 0) {
      missingEvidence.push('At least one readable official documentation page');
    }
    if (evidenceContext.officialClaimCount <= 0) {
      missingEvidence.push('Verified OFFICIAL excerpt-backed documentation claims');
    }
    if (!evidenceContext.hasRegistrationEvidence) {
      missingEvidence.push('Official evidence covering app registration / self-serve signup');
    }
    if (
      !evidenceContext.isShortCircuitedNonOAuth &&
      authType !== 'api_key_only' &&
      authType !== 'no_public_api' &&
      authType !== 'partner_only' &&
      !evidenceContext.hasProductionAccessEvidence
    ) {
      missingEvidence.push('Official evidence covering production / external user access rules');
    }

    if (missingEvidence.length > 0) {
      rationale.push(
        `Not rated: insufficient verified official evidence (${missingEvidence.join('; ')}).`
      );
      return unratedResult(rationale, missingEvidence, triggeredGates, unknownGates);
    }
  }

  // Weighted transparency score (informational alongside rule tier)
  let score = 0;
  if (gates.no_public_access === true || authType === 'no_public_api') score += 100;
  if (gates.partner_or_contract_gate === true || authType === 'partner_only') score += 80;
  if (gates.self_serve_signup === false) score += 40;
  if (gates.security_assessment === true) score += 40;
  if (gates.manual_review === true) score += 20;
  if (gates.demo_video === true) score += 15;
  if (gates.domain_or_business_verification === true) score += 15;
  if (gates.enterprise_admin_consent === true) score += 10;
  if (gates.paid_account_required === true) score += 10;

  // Hard deterministic tier precedence (confirmed true gates / confirmed authType)
  if (gates.no_public_access === true || authType === 'no_public_api') {
    if (!triggeredGates.includes('no_public_access')) {
      triggeredGates.push('no_public_access');
    }
    rationale.push('Gated: no_public_access or authType=no_public_api blocks external authorization.');
    return {
      difficulty: 'Gated',
      rated: true,
      isLowerBound: false,
      unknownGates,
      triggeredGates,
      rationale,
      missingEvidence,
      score,
    };
  }

  if (gates.partner_or_contract_gate === true || authType === 'partner_only') {
    if (!triggeredGates.includes('partner_or_contract_gate')) {
      triggeredGates.push('partner_or_contract_gate');
    }
    rationale.push('Gated: partner_or_contract_gate or authType=partner_only requires approval/contract before access.');
    return {
      difficulty: 'Gated',
      rated: true,
      isLowerBound: false,
      unknownGates,
      triggeredGates,
      rationale,
      missingEvidence,
      score,
    };
  }

  if (gates.self_serve_signup === null) {
    missingEvidence.push('Confirmed self-serve signup availability');
    rationale.push('Not rated: self_serve_signup is unknown (never treated as Gated or Easy).');
    return unratedResult(rationale, missingEvidence, triggeredGates, unknownGates);
  }

  if (gates.self_serve_signup === false) {
    rationale.push('self_serve_signup is false: cannot register a Provider OAuth App via self-serve portal.');
    rationale.push('Gated: confirmed self_serve_signup is unavailable, blocking independent setup.');
    return {
      difficulty: 'Gated',
      rated: true,
      isLowerBound: false,
      unknownGates,
      triggeredGates,
      rationale,
      missingEvidence,
      score,
    };
  }

  const heavyReviewCombo =
    gates.manual_review === true &&
    gates.demo_video === true &&
    gates.domain_or_business_verification === true;

  if (gates.security_assessment === true || heavyReviewCombo) {
    const isLowerBound = unknownGates.length > 0;
    if (isLowerBound) {
      missingEvidence.push(
        ...unknownGates.map((g) => `${GATE_LABELS[g]} (unknown; could raise tier)`)
      );
    }
    if (gates.security_assessment === true) {
      rationale.push(
        `${isLowerBound ? 'At least Hard' : 'Hard'}: security_assessment (e.g., CASA / third-party audit) is required.`
      );
    }
    if (heavyReviewCombo) {
      rationale.push(
        `${isLowerBound ? 'At least Hard' : 'Hard'}: combined manual_review + demo_video + domain_or_business_verification review stack.`
      );
    }
    if (isLowerBound) {
      rationale.push(`Lower-bound rating: unknown gates remain (${unknownGates.join(', ')}).`);
    }
    return {
      difficulty: 'Hard',
      rated: true,
      isLowerBound,
      unknownGates,
      triggeredGates,
      rationale,
      missingEvidence,
      score,
    };
  }

  const moderateGates: GateKey[] = [
    'manual_review',
    'demo_video',
    'domain_or_business_verification',
    'paid_account_required',
    'enterprise_admin_consent',
  ];
  const hitModerate = moderateGates.filter((g) => gates[g] === true);
  if (hitModerate.length > 0) {
    const isLowerBound = unknownGates.length > 0;
    if (isLowerBound) {
      missingEvidence.push(
        ...unknownGates.map((g) => `${GATE_LABELS[g]} (unknown; could raise tier)`)
      );
    }
    rationale.push(
      `${isLowerBound ? 'At least Moderate' : 'Moderate'}: friction gates active (${hitModerate.join(', ')})${
        isLowerBound ? `; unknown gates remain (${unknownGates.join(', ')}).` : '.'
      }`
    );
    return {
      difficulty: 'Moderate',
      rated: true,
      isLowerBound,
      unknownGates,
      triggeredGates,
      rationale,
      missingEvidence,
      score,
    };
  }

  if (authType === 'api_key_only') {
    const unknownBlockers = (['no_public_access', 'partner_or_contract_gate'] as GateKey[]).filter(
      (g) => gates[g] === null
    );
    if (unknownBlockers.length > 0) {
      missingEvidence.push(...unknownBlockers.map((g) => `${GATE_LABELS[g]} status`));
      rationale.push('Not rated: could not confirm absence of public/partner gates for API-key provider.');
      return unratedResult(rationale, missingEvidence, triggeredGates, unknownGates);
    }
    if (unknownGates.length > 0) {
      missingEvidence.push(...unknownGates.map((g) => `${GATE_LABELS[g]} (confirmed true/false)`));
      rationale.push(
        `Not rated: cannot assign Instant when gates remain unknown (${unknownGates.join(', ')}).`
      );
      return unratedResult(rationale, missingEvidence, triggeredGates, unknownGates);
    }
    rationale.push('Instant: self_serve_signup=true, confirmed zero review/verification gates, and API-key-only auth.');
    return {
      difficulty: 'Instant',
      rated: true,
      isLowerBound: false,
      unknownGates: [],
      triggeredGates,
      rationale,
      missingEvidence,
      score,
    };
  }

  // Never let unknown gates silently fall through to Easy (score 0)
  if (unknownGates.length > 0) {
    missingEvidence.push(...unknownGates.map((g) => `${GATE_LABELS[g]} (confirmed true/false)`));
    rationale.push(
      `Not rated: cannot assign Easy when gates remain unknown (${unknownGates.join(', ')}).`
    );
    return unratedResult(rationale, missingEvidence, triggeredGates, unknownGates);
  }

  rationale.push('Easy: self_serve_signup=true with all verification, review, audit, and partner gates confirmed false.');
  return {
    difficulty: 'Easy',
    rated: true,
    isLowerBound: false,
    unknownGates: [],
    triggeredGates,
    rationale,
    missingEvidence,
    score,
  };
}

/**
 * Deterministic Readiness Ladder invariant:
 * A rung must never be "ready" when any earlier required rung (L1 -> L2 -> L3 -> L4)
 * is "blocked". (`not_applicable` rungs do not block later rungs.)
 * Caps violating later rungs to "blocked" with an explicit explanatory note without mutating input.
 */
export function enforceLadderInvariant(ladder: ReadinessRung[]): ReadinessRung[] {
  const order: ReadinessRung['id'][] = ['L1_TEST', 'L2_PILOT', 'L3_PRODUCTION', 'L4_SCALE'];
  const byId = new Map<ReadinessRung['id'], ReadinessRung>();
  for (const r of ladder) byId.set(r.id, r);

  let earliestBlocker: ReadinessRung['id'] | null = null;
  const overrides = new Map<ReadinessRung['id'], ReadinessRung>();

  for (const id of order) {
    const rung = byId.get(id);
    if (!rung) continue;
    if (earliestBlocker && rung.status === 'ready') {
      const capNote =
        earliestBlocker === 'L3_PRODUCTION'
          ? 'Capped by L3 Production blocker'
          : `Capped by earlier blocked rung (${earliestBlocker})`;
      const hasNote =
        rung.summary.includes(capNote) || rung.blockers.some((b) => b.includes(capNote));
      overrides.set(id, {
        ...rung,
        status: 'blocked' as const,
        summary: hasNote ? rung.summary : `${rung.summary} (${capNote}.)`,
        blockers: hasNote ? rung.blockers : [capNote, ...rung.blockers],
      });
    } else if (rung.status === 'blocked' && earliestBlocker === null) {
      earliestBlocker = id;
    }
  }

  return ladder.map((r) => overrides.get(r.id) ?? { ...r });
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
  restrictedGatesDelta: GateKey[] = [],
  baseRated = true
): UseCaseEvaluation {
  const effectiveGates: BooleanGates = { ...baseGates };
  const adjustmentNotes: string[] = [];

  if (!baseRated || authType === 'unknown') {
    return {
      effectiveGates,
      rubric: computeDifficulty(effectiveGates, authType),
      ladder: enforceLadderInvariant(
        baseLadder.map((rung) => ({
          ...rung,
          definition: READINESS_RUNG_META[rung.id].definition,
          status: null,
          difficulty: null,
        }))
      ),
      adjustmentNotes: [
        'Base guide is not rated due to missing official evidence; use-case simulation is disabled until evidence is gathered.',
      ],
    };
  }

  if (useCase.audience === 'internal') {
    if (effectiveGates.manual_review === true) {
      effectiveGates.manual_review = false;
      adjustmentNotes.push(
        'Internal audience (assumption): public marketplace/external manual review waived for single-org internal use.'
      );
    }
    if (effectiveGates.demo_video === true) {
      effectiveGates.demo_video = false;
      adjustmentNotes.push(
        'Internal audience (assumption): external reviewer demo video waived when only internal users authorize.'
      );
    }
    if (effectiveGates.security_assessment === true) {
      effectiveGates.security_assessment = false;
      adjustmentNotes.push(
        'Internal audience (assumption): third-party public-app security assessment typically does not apply to internal-only apps (confirm with provider policy).'
      );
    }
    if (effectiveGates.domain_or_business_verification === true) {
      effectiveGates.domain_or_business_verification = false;
      adjustmentNotes.push(
        'Internal audience (assumption): public brand/domain verification is usually relaxed for internal workspace apps.'
      );
    }
  } else {
    adjustmentNotes.push(
      'Public multi-tenant audience: full external user verification, review, and listing gates apply.'
    );
  }

  if (useCase.scopeTier === 'restricted') {
    for (const gate of restrictedGatesDelta) {
      if (effectiveGates[gate] !== true && useCase.audience === 'public') {
        effectiveGates[gate] = true;
        adjustmentNotes.push(
          `Restricted scopes: enables ${GATE_LABELS[gate]} for public production access.`
        );
      }
    }
  } else if (restrictedGatesDelta.length > 0 && useCase.scopeTier === 'narrow') {
    for (const gate of restrictedGatesDelta) {
      if (
        effectiveGates[gate] === true &&
        gate !== 'no_public_access' &&
        gate !== 'partner_or_contract_gate'
      ) {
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
    if (!rubric.rated) {
      return {
        ...rung,
        definition: baseMeta.definition,
        status: rung.status,
        difficulty: null,
      };
    }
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
        status: rung.status,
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
          difficulty:
            effectiveGates.partner_or_contract_gate === true ||
            effectiveGates.no_public_access === true
              ? 'Gated'
              : effectiveGates.self_serve_signup === true
                ? 'Easy'
                : null,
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
  checkIds(
    guide.verdictCard.timeModel.handsOnEffort.claimIds,
    'timeModel.handsOnEffort',
    guide.verdictCard.timeModel.handsOnEffort.published
  );
  checkIds(
    guide.verdictCard.timeModel.providerReviewWait.claimIds,
    'timeModel.providerReviewWait',
    guide.verdictCard.timeModel.providerReviewWait.published
  );
  checkIds(
    guide.verdictCard.timeModel.likelyCalendarTime.claimIds,
    'timeModel.likelyCalendarTime',
    guide.verdictCard.timeModel.likelyCalendarTime.published
  );

  for (const [gate, ev] of Object.entries(guide.verdictCard.gateEvidence)) {
    const isTriggered = guide.verdictCard.triggeredGates.includes(gate as GateKey);
    checkIds(ev.claimIds, `gateEvidence.${gate}`, ev.status === 'confirmed' || isTriggered);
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
      uncitedSections.length === 0 &&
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

export function defaultUnknownGates(): BooleanGates {
  return {
    self_serve_signup: null,
    domain_or_business_verification: null,
    manual_review: null,
    demo_video: null,
    security_assessment: null,
    partner_or_contract_gate: null,
    paid_account_required: null,
    enterprise_admin_consent: null,
    no_public_access: null,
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

/**
 * Returns true only when a guide actually holds a grounded rating backed by official evidence.
 */
export function isGuideRated(guide: Guide): boolean {
  const vc = guide.verdictCard;
  const st = guide.verificationLedger.stats;
  if (vc.rated === false || vc.difficulty === null) return false;
  if (vc.authType === 'unknown') return false;
  if (st.partial) return false;
  if (st.pagesRead <= 0) return false;
  const officialClaims = guide.evidence.filter((e) => e.tag === 'OFFICIAL').length;
  return officialClaims > 0;
}

const OFFICIAL_AUTH_EVIDENCE_RE =
  /\b(oauth|oidc|openid|authorization code|pkce|client_id|authorize|api[- ]key|bearer token|server[- ]token|x-[a-z-]+token|no public api|partner[- ]only)\b/i;

/**
 * Returns true when a guide contains at least one verified OFFICIAL excerpt
 * directly supporting its authentication mechanism.
 */
export function hasOfficialAuthSupport(guide: Guide): boolean {
  if (guide.verdictCard.authType === 'unknown') return false;
  return guide.evidence.some(
    (e) =>
      e.tag === 'OFFICIAL' &&
      Boolean(e.excerpt && e.excerpt.trim().length > 0) &&
      e.verification?.excerptMatched !== false &&
      e.verification?.judgeSupported !== false &&
      OFFICIAL_AUTH_EVIDENCE_RE.test(`${e.claim} ${e.excerpt ?? ''}`)
  );
}

/**
 * Returns the authType to display in directory rows, guide headers, and metadata.
 * Unrated guides show "unknown" unless a verified OFFICIAL excerpt supports authType.
 */
export function getEffectiveDisplayAuthType(guide: Guide): AuthType {
  if (guide.verdictCard.authType === 'unknown') return 'unknown';
  if (isGuideRated(guide)) return guide.verdictCard.authType;
  return hasOfficialAuthSupport(guide) ? guide.verdictCard.authType : 'unknown';
}

export function isExcerptMatchedNotJudged(item: {
  verification?: { excerptMatched?: boolean; judgeSupported?: boolean };
}): boolean {
  return (
    item.verification?.excerptMatched === true &&
    typeof item.verification?.judgeSupported !== 'boolean'
  );
}

export function isQuotaLimitedGuide(guide: Guide): boolean {
  if (isGuideRated(guide)) return false;
  const text = [
    ...guide.verificationLedger.stats.partialReasons,
    guide.verdictCard.biggestBlocker,
    ...guide.verdictCard.missingEvidence,
  ].join(' ');
  return /quota limit reached/i.test(text);
}

export function getRatingDisplayLabel(guide: Guide): string {
  if (isGuideRated(guide)) {
    return formatDifficultyLabel(
      guide.verdictCard.difficulty,
      Boolean(guide.verdictCard.isLowerBound)
    );
  }
  return isQuotaLimitedGuide(guide) ? 'Not rated (quota limit reached)' : 'Not rated';
}

/**
 * Builds page title and OpenGraph/Twitter metadata using the exact same
 * rated/Not rated and effective auth logic as the rendered guide page body.
 */
export function buildGuideMetadata(
  guide: Guide | null,
  slug: string,
  seedName?: string | null
): {
  title: string;
  description: string;
  openGraph: { title: string; description: string };
  twitter: { card: 'summary'; title: string; description: string };
} {
  if (guide) {
    const rated = isGuideRated(guide);
    const ratingLabel = getRatingDisplayLabel(guide);
    const authType = getEffectiveDisplayAuthType(guide);
    const title = `${guide.appName}: ${ratingLabel} (${authType})`;
    const description = rated
      ? guide.verdictCard.summary
      : `${guide.appName} is ${ratingLabel} (${authType}). Insufficient verified official evidence was collected to issue a rating.`;
    return {
      title,
      description,
      openGraph: { title, description },
      twitter: { card: 'summary', title, description },
    };
  }

  const name = seedName ?? slug.replace(/-/g, ' ');
  const title = `${name}: Not Yet Investigated`;
  const description = `Run live OAuth readiness research and verification probes for ${name}.`;
  return {
    title,
    description,
    openGraph: { title, description },
    twitter: { card: 'summary', title, description },
  };
}
