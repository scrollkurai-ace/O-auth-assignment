import { z } from 'zod';
import type { ComposioCheckResult, OAuthProbeOutput } from '@/lib/interfaces';
import {
  checkClaimIntegrity,
  computeDifficulty,
  defaultUnknownGates,
  emptyGateEvidence,
  enforceLadderInvariant,
  type RatingEvidenceContext,
} from '@/lib/rubric';
import {
  CONCEPT_DEFINITIONS,
  GateKeySchema,
  GuideSchema,
  READINESS_RUNG_META,
  ReadinessRungIdSchema,
  makeUseCaseKey,
  type AuthType,
  type BooleanGates,
  type ClassifyResult,
  type ConflictNote,
  type CopyDraft,
  type EvidenceItem,
  type GateEvidenceItem,
  type GateEvidenceMap,
  type GateKey,
  type Gotcha,
  type Guide,
  type GuideSource,
  type GuideStep,
  type Prerequisite,
  type ReadinessRung,
  type ReadinessRungId,
  type ResolveResult,
  type RunState,
  type RunStats,
  type TimeRange,
  type UseCaseContext,
} from '@/lib/schema';
import { safeUrl, stripLongDashesDeep } from '@/lib/utils';
import {
  generateJson,
  getPrimaryModel,
  isLlmConfigured,
  wrapUntrustedSource,
  type TokenUsageTracker,
} from './llm';
import type { ResearchOutput } from './research';
import type { VerifyResult } from './verify';

const GATE_KEYS: GateKey[] = [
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

const RUNG_ORDER: ReadinessRungId[] = ['L1_TEST', 'L2_PILOT', 'L3_PRODUCTION', 'L4_SCALE'];

const LlmTimeRangeSchema = z.object({
  min: z.number().nonnegative().nullable().default(null),
  max: z.number().nonnegative().nullable().default(null),
  unit: z.enum(['minutes', 'hours', 'days', 'weeks', 'months']).nullable().default(null),
  display: z.string().min(1).default('Not published'),
  basis: z.string().min(1).default('Not published in verified official docs.'),
  published: z.boolean().default(false),
  claimIds: z.array(z.string()).default([]),
});

const LlmGateItemSchema = z.object({
  value: z.boolean().nullable().default(null),
  status: z.enum(['confirmed', 'inferred', 'unknown']).default('unknown'),
  claimIds: z.array(z.string()).default([]),
  note: z.string().optional(),
});

const LlmSynthesisSchema = z.object({
  summary: z.string().min(1),
  biggestBlocker: z.string().min(1),
  nextAction: z.string().min(1),
  verdictClaimIds: z.array(z.string()).default([]),
  gateAssessments: z
    .record(z.string(), LlmGateItemSchema)
    .default({}),
  restrictedGatesDelta: z.array(GateKeySchema).default([]),
  timeModel: z
    .object({
      handsOnEffort: LlmTimeRangeSchema.optional(),
      providerReviewWait: LlmTimeRangeSchema.optional(),
      likelyCalendarTime: LlmTimeRangeSchema.optional(),
    })
    .optional(),
  costs: z
    .object({
      summary: z.string().default('Pricing / paid-tier requirements were not confirmed in fetched docs.'),
      tiers: z.array(z.string()).default([]),
      claimIds: z.array(z.string()).default([]),
    })
    .optional(),
  ladder: z
    .array(
      z.object({
        id: ReadinessRungIdSchema,
        status: z.enum(['ready', 'blocked', 'conditional', 'not_applicable', 'unknown']),
        summary: z.string().min(1),
        blockers: z.array(z.string()).default([]),
        prerequisites: z.array(z.string()).default([]),
        claimIds: z.array(z.string()).default([]),
      })
    )
    .default([]),
  conceptClarification: z
    .object({
      provider_oauth_app: z.string().min(1),
      integration: z.string().min(1),
      user_connection: z.string().min(1),
      managed_oauth_app: z.string().min(1),
    })
    .optional(),
  prerequisites: z
    .array(
      z.object({
        id: z.string().min(1),
        category: z.enum([
          'account',
          'domain',
          'legal',
          'branding',
          'video',
          'security',
          'billing',
          'technical',
          'review',
        ]),
        title: z.string().min(1),
        requiredForRung: ReadinessRungIdSchema,
        status: z.enum(['required', 'recommended', 'conditional', 'unknown']),
        detail: z.string().min(1),
        owner: z.enum(['AGENT_CAN_DO', 'YOU']),
        claimIds: z.array(z.string()).default([]),
      })
    )
    .default([]),
  steps: z
    .array(
      z.object({
        title: z.string().min(1),
        consoleUrl: z.string().nullable().default(null),
        exactInputs: z
          .array(
            z.object({
              key: z.string(),
              value: z.string(),
              isPlaceholder: z.boolean().default(false),
            })
          )
          .default([]),
        owner: z.enum(['AGENT_CAN_DO', 'YOU']),
        doneWhen: z.string().min(1),
        targetRung: ReadinessRungIdSchema,
        concept: z.enum([
          'provider_oauth_app',
          'integration',
          'user_connection',
          'managed_oauth_app',
        ]),
        notes: z.string().nullable().default(null),
        claimIds: z.array(z.string()).default([]),
      })
    )
    .default([]),
  drafts: z
    .array(
      z.object({
        id: z.string().min(1),
        title: z.string().min(1),
        kind: z.enum([
          'redirect_uri',
          'scope_justification',
          'privacy_clause',
          'reviewer_instructions',
          'other',
        ]),
        placeholders: z.array(z.string()).default([]),
        content: z.string().min(1),
        note: z.string().nullable().default(null),
      })
    )
    .default([]),
  gotchas: z
    .array(
      z.object({
        id: z.string().min(1),
        symptom: z.string().min(1),
        workaround: z.string().min(1),
        escalationPath: z.string().min(1),
        severity: z.enum(['low', 'medium', 'high', 'blocker']),
        claimIds: z.array(z.string()).default([]),
      })
    )
    .default([]),
  openQuestions: z.array(z.string()).default([]),
  scopeComparison: z
    .object({
      narrowNotes: z.string(),
      restrictedNotes: z.string(),
      internalNotes: z.string(),
      publicNotes: z.string(),
      restrictedGatesDelta: z.array(GateKeySchema).default([]),
    })
    .optional(),
});

export function normalizeLadderStatus(
  raw: unknown
): 'ready' | 'blocked' | 'conditional' | 'not_applicable' | 'unknown' {
  if (typeof raw !== 'string') return 'unknown';
  const normalized = raw.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (
    ['ready', 'available', 'supported', 'live', 'open', 'pass', 'passed', 'complete', 'completed', 'yes'].includes(
      normalized
    )
  ) {
    return 'ready';
  }
  if (
    ['conditional', 'limited', 'restricted', 'partial', 'review', 'manual', 'pending', 'caveat'].includes(
      normalized
    )
  ) {
    return 'conditional';
  }
  if (
    ['blocked', 'gated', 'unavailable', 'unsupported', 'denied', 'closed', 'no', 'none'].includes(
      normalized
    )
  ) {
    return 'blocked';
  }
  if (['not_applicable', 'n/a', 'na', 'exempt', 'skipped', 'unused'].includes(normalized)) {
    return 'not_applicable';
  }
  return 'unknown';
}

export function normalizeOpenQuestions(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item === 'string' && item.trim()) {
      out.push(item.trim());
    } else if (item && typeof item === 'object') {
      const rec = item as Record<string, unknown>;
      const text = rec.question ?? rec.text ?? rec.summary ?? rec.title;
      if (typeof text === 'string' && text.trim()) {
        out.push(text.trim());
      }
    }
  }
  return out;
}

/**
 * Normalizes minor LLM formatting drift strictly without inventing facts
 * before running Zod validation against LlmSynthesisSchema.
 */
export function normalizeLlmSynthesisPayload(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const obj = { ...(raw as Record<string, unknown>) };

  if (Array.isArray(obj.ladder)) {
    obj.ladder = obj.ladder.map((entry) => {
      if (!entry || typeof entry !== 'object') return entry;
      const rec = { ...(entry as Record<string, unknown>) };
      rec.status = normalizeLadderStatus(rec.status);
      if (typeof rec.id === 'string') {
        const upper = rec.id.trim().toUpperCase();
        if (upper === 'L1' || upper === 'L1_TEST') rec.id = 'L1_TEST';
        else if (upper === 'L2' || upper === 'L2_PILOT') rec.id = 'L2_PILOT';
        else if (upper === 'L3' || upper === 'L3_PRODUCTION') rec.id = 'L3_PRODUCTION';
        else if (upper === 'L4' || upper === 'L4_SCALE') rec.id = 'L4_SCALE';
      }
      if (!Array.isArray(rec.blockers)) rec.blockers = [];
      if (!Array.isArray(rec.prerequisites)) rec.prerequisites = [];
      if (!Array.isArray(rec.claimIds)) rec.claimIds = [];
      return rec;
    });
  }

  if (obj.openQuestions !== undefined) {
    obj.openQuestions = normalizeOpenQuestions(obj.openQuestions);
  }

  // Normalize prerequisite/step status & owner drift safely
  if (Array.isArray(obj.prerequisites)) {
    obj.prerequisites = obj.prerequisites.map((p) => {
      if (!p || typeof p !== 'object') return p;
      const rec = { ...(p as Record<string, unknown>) };
      if (typeof rec.status === 'string') {
        const s = rec.status.trim().toLowerCase();
        if (['required', 'recommended', 'conditional', 'unknown'].includes(s)) rec.status = s;
        else rec.status = 'unknown';
      }
      if (rec.owner !== 'AGENT_CAN_DO' && rec.owner !== 'YOU') {
        rec.owner = 'YOU';
      }
      return rec;
    });
  }

  if (Array.isArray(obj.steps)) {
    obj.steps = obj.steps.map((s) => {
      if (!s || typeof s !== 'object') return s;
      const rec = { ...(s as Record<string, unknown>) };
      if (rec.owner !== 'AGENT_CAN_DO' && rec.owner !== 'YOU') {
        rec.owner = 'YOU';
      }
      if (!Array.isArray(rec.exactInputs)) rec.exactInputs = [];
      if (!Array.isArray(rec.claimIds)) rec.claimIds = [];
      return rec;
    });
  }

  return obj;
}

export interface SynthesizeParams {
  resolved: ResolveResult;
  classification: ClassifyResult;
  useCase: UseCaseContext;
  research: ResearchOutput | null;
  verified: VerifyResult | null;
  probeOutput: OAuthProbeOutput;
  composioResult: ComposioCheckResult;
  tracker: TokenUsageTracker;
  durationMs: number;
  partialReasons: string[];
  signal?: AbortSignal;
}

function unpublishedTimeRange(basis: string, claimIds: string[]): TimeRange {
  return {
    min: null,
    max: null,
    unit: null,
    display: null,
    basis,
    published: false,
    claimIds,
  };
}

const DEVELOPER_HOST_PREFIXES = [
  'dev.',
  'developer.',
  'developers.',
  'docs.',
  'doc.',
  'api.',
  'console.',
  'platform.',
  'apps.',
  'portal.',
  'cloud.',
  'build.',
  'partners.',
  'support.',
];

/**
 * Rejects bare consumer homepages (e.g., https://instagram.com or https://quickbooks.intuit.com)
 * so failed or ungrounded runs never show a consumer homepage as "Open Console".
 */
export function sanitizeDeveloperConsoleUrl(
  candidate: string | null | undefined,
  canonicalUrl: string | null | undefined
): string | null {
  const safe = safeUrl(candidate);
  if (!safe) return null;
  try {
    const parsed = new URL(safe);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    const pathClean = parsed.pathname.replace(/\/+$/, '');
    const looksDeveloperHost = DEVELOPER_HOST_PREFIXES.some((p) => host.startsWith(p));
    if (looksDeveloperHost || pathClean.length > 0) {
      return safe;
    }
    const safeCanon = safeUrl(canonicalUrl);
    if (safeCanon) {
      const canonHost = new URL(safeCanon).hostname.toLowerCase().replace(/^www\./, '');
      if (host === canonHost) {
        return null;
      }
    }
    // Even without canonicalUrl match, a bare root domain with no developer subdomain/path is not a console URL
    return null;
  } catch {
    return null;
  }
}

const GATE_KEYWORDS: Record<GateKey, RegExp> = {
  self_serve_signup:
    /\b(register|registration|pre-registration|dynamic client registration|dcr|create (?:an? )?(?:oauth )?app|creating (?:the |an? )?(?:oauth )?app|new (?:oauth )?app|oauth_applications|self[- ]serve|unauthenticated|sign[- ]?up|dashboard modal|developer portal)\b/i,
  domain_or_business_verification:
    /\b(business verification|domain verification|verify your domain|verified business|brand verification|meta verified)\b/i,
  manual_review:
    /\b(app review|manual review|review process|submit .* review|marketplace review|advanced access|approval process|provider approval)\b/i,
  demo_video:
    /\b(demo video|screencast|video walkthrough|record a video|video demonstration)\b/i,
  security_assessment:
    /\b(casa|security assessment|penetration test|pen test|third[- ]party audit|soc ?2|\bal[12]\b)\b/i,
  partner_or_contract_gate:
    /\b(partner program|partner[- ]only|commercial agreement|enterprise agreement|contact sales|signed contract|invite[- ]only|waitlist|approved partner)\b/i,
  paid_account_required:
    /\b(free tier|free plan|free account|paid plan|paid account|subscription required|billing required|credit card required|pricing|monthly quota)\b/i,
  enterprise_admin_consent:
    /\b(admin consent|administrator approval|admin approval|workspace admin|tenant admin|org admin|organization admin)\b/i,
  no_public_access:
    /\b(all app users|any app user|any user|any developer|external users?|public(?:ly)? (?:available|accessible|oauth|listing|marketplace)|no public api|private api only|internal only|outside your org|third[- ]party clients|multi[- ]tenant|general public)\b/i,
};

const GATE_CRITERIA: Record<GateKey, string> = {
  self_serve_signup:
    'true ONLY if the excerpt directly shows any developer can self-serve register/create an OAuth app/client (portal, CLI, API, or unauthenticated dynamic client registration). Merely saying "<App> supports OAuth", "recommended if building applications", or "developer portal returned HTTP 200" does NOT prove true. false ONLY if the excerpt explicitly states self-serve signup/registration is closed, invite-only, or requires provider/sales approval.',
  domain_or_business_verification:
    'true ONLY if the excerpt explicitly requires domain verification, business verification, verified business account, or brand verification (e.g., before publishing or using the app). false ONLY if the excerpt explicitly states no domain/business verification is required.',
  manual_review:
    'true ONLY if the excerpt explicitly requires manual app review, submission review, or provider approval before production/public/advanced access. false ONLY if the excerpt explicitly states no manual review or approval is required.',
  demo_video:
    'true ONLY if the excerpt explicitly requires a demo video or screencast submission. false ONLY if the excerpt explicitly states no demo video is required.',
  security_assessment:
    'true ONLY if the excerpt explicitly requires a formal security assessment/audit (e.g., CASA, pen test, SOC 2). false ONLY if the excerpt explicitly states no security assessment is required.',
  partner_or_contract_gate:
    'true ONLY if the excerpt explicitly requires joining a partner program, signing a commercial contract, or contacting sales to obtain API/OAuth access. false ONLY if the excerpt explicitly states no partner program or contract is required.',
  paid_account_required:
    'true ONLY if the excerpt explicitly requires a paid plan/subscription/billing to use the API/OAuth or create apps. false ONLY if the excerpt explicitly states a free account/plan/tier is available.',
  enterprise_admin_consent:
    'true ONLY if the excerpt explicitly requires workspace/tenant/org admin approval or consent for users to authorize apps. false ONLY if the excerpt explicitly states individual users can authorize without admin consent.',
  no_public_access:
    'true ONLY if the excerpt explicitly states there is no public API or external/public access is prohibited. false ONLY if the excerpt explicitly states any/all app users or external public users can authorize in production (e.g., active for all app users after review). Merely saying "<App> supports OAuth", "implements PKCE", or "can act as an OAuth server for third-party clients" does NOT prove false.',
};

const GENERIC_OAUTH_MENTION_RE =
  /\b(supports?|implements?|offers?|provides?|uses?)\s+oauth\b|\bcan act as an oauth\b|\brecommended if you(?:'re| are) building applications\b|\boauth\s*2(?:\.0|\.1)?\s+and\s+2\.1\b/i;

const SELF_SERVE_PROOF_RE =
  /\b(register|registration|pre-registration|dynamic client registration|dcr|unauthenticated|create\s+(?:the\s+|an?\s+)?(?:oauth\s+)?app|creating\s+(?:the\s+|an?\s+)?(?:oauth\s+)?app|new\s+(?:oauth\s+)?app|oauth_applications|self[- ]serve|sign[- ]?up|post\s+\/oauth\/register)\b/i;

const PUBLIC_ACCESS_PROOF_RE =
  /\b(all\s+(?:app\s+)?users|any\s+(?:app\s+|external\s+)?user|any\s+developer|external\s+users?|public(?:ly)?\s+(?:available|accessible|oauth|listing|marketplace|users?)|multi[- ]tenant|outside\s+(?:your|the)\s+(?:org|organization|workspace)|everyone|general\s+public|active\s+for\s+all)\b/i;

/**
 * Defense-in-depth deterministic check rejecting generic "supports OAuth"
 * excerpts that cannot by themselves prove self_serve_signup=true or
 * no_public_access=false.
 */
export function failsGenericGateGuard(
  gate: GateKey,
  value: boolean,
  excerpt: string
): string | null {
  if (!excerpt || !excerpt.trim()) {
    return 'Empty excerpt cannot prove a gate.';
  }
  if (gate === 'self_serve_signup' && value === true) {
    if (GENERIC_OAUTH_MENTION_RE.test(excerpt) && !SELF_SERVE_PROOF_RE.test(excerpt)) {
      return 'Excerpt only states OAuth is supported/recommended; it does not prove self-serve app registration.';
    }
    if (/^portal returned http \d+/i.test(excerpt.trim())) {
      return 'An HTTP 200 portal reachability probe does not prove self-serve app registration.';
    }
  }
  if (gate === 'no_public_access' && value === false) {
    if (
      (GENERIC_OAUTH_MENTION_RE.test(excerpt) || /\bpkce\b/i.test(excerpt)) &&
      !PUBLIC_ACCESS_PROOF_RE.test(excerpt)
    ) {
      return 'Excerpt only mentions OAuth/PKCE support; it does not prove public external users can authorize in production.';
    }
  }
  return null;
}

function isVerifiedOfficialClaim(e: EvidenceItem): boolean {
  return (
    e.tag === 'OFFICIAL' &&
    e.verification?.excerptMatched === true &&
    e.verification?.judgeSupported !== false &&
    typeof e.excerpt === 'string' &&
    e.excerpt.trim().length > 0
  );
}

/**
 * Ranks and selects candidate verified OFFICIAL claims for a gate, ALWAYS
 * preferring verified OFFICIAL documentation excerpts over TESTED probes
 * or non-official claims. Does NOT confirm the gate by itself; the per-gate
 * excerpt judge must decide whether the excerpt proves true/false.
 */
export function selectBestOfficialClaimsForGate(
  gate: GateKey,
  assessedClaimIds: string[],
  evidence: EvidenceItem[]
): string[] {
  const byId = new Map<string, EvidenceItem>();
  for (const e of evidence) byId.set(e.id, e);

  const kw = GATE_KEYWORDS[gate];
  const scoreItem = (e: EvidenceItem): number => {
    let score = 0;
    const excerpt = e.excerpt ?? '';
    const claim = e.claim ?? '';
    const urlPath = e.sourceUrl ?? '';
    if (kw.test(excerpt)) score += 4;
    if (kw.test(claim)) score += 2;
    if (kw.test(urlPath)) score += 1;
    if (gate === 'self_serve_signup' && /\/register(?:\.md|\/|$)/i.test(urlPath)) score += 2;
    if (gate === 'self_serve_signup' && GENERIC_OAUTH_MENTION_RE.test(excerpt) && !SELF_SERVE_PROOF_RE.test(excerpt)) {
      score -= 3;
    }
    if (gate === 'no_public_access' && GENERIC_OAUTH_MENTION_RE.test(excerpt) && !PUBLIC_ACCESS_PROOF_RE.test(excerpt)) {
      score -= 3;
    }
    return score;
  };

  const verifiedOfficial = evidence.filter(isVerifiedOfficialClaim);
  const matchingOfficial = verifiedOfficial
    .map((e) => ({ e, score: scoreItem(e) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.e.id);

  const citedOfficial = assessedClaimIds.filter((id) => {
    const item = byId.get(id);
    return item ? isVerifiedOfficialClaim(item) : false;
  });

  // Always prefer verified OFFICIAL claims over probes/non-official items.
  if (matchingOfficial.length > 0) {
    const ordered: string[] = [];
    for (const id of matchingOfficial) {
      if (!ordered.includes(id)) ordered.push(id);
    }
    for (const id of citedOfficial) {
      if (!ordered.includes(id)) ordered.push(id);
    }
    return ordered.slice(0, 3);
  }

  if (citedOfficial.length > 0) {
    return Array.from(new Set(citedOfficial)).slice(0, 3);
  }

  return Array.from(new Set(assessedClaimIds)).slice(0, 3);
}

const GateJudgeResponseSchema = z.object({
  verdicts: z.array(
    z.object({
      gate: GateKeySchema,
      proves: z.boolean(),
      supportingClaimIds: z.array(z.string()).default([]),
      note: z.string().default(''),
    })
  ),
});

export interface GateJudgeInput {
  gateEvidence: GateEvidenceMap;
  evidence: EvidenceItem[];
  fallbackClaimId: string;
  tracker?: TokenUsageTracker;
  signal?: AbortSignal;
}

export interface GateJudgeOutput {
  gates: BooleanGates;
  gateEvidence: GateEvidenceMap;
  judgeSkipped: boolean;
}

/**
 * Strict per-gate verification pass:
 * 1. Promotes verified OFFICIAL claims ahead of TESTED probes for each gate.
 * 2. Requires every confirmed/inferred gate with value !== null to be judged
 *    strictly against its verbatim OFFICIAL excerpt(s) alone:
 *    "Does this sentence by itself prove this gate is true or false?"
 * 3. Fails closed (value=null, status='unknown') when an excerpt does not
 *    prove the gate, or leaves gates[key]=null when the judge is skipped.
 */
export async function judgeGateAssessments(input: GateJudgeInput): Promise<GateJudgeOutput> {
  const { evidence, fallbackClaimId, tracker, signal } = input;
  const gates: BooleanGates = defaultUnknownGates();
  const nextEvidence: GateEvidenceMap = { ...input.gateEvidence };
  const byId = new Map<string, EvidenceItem>();
  for (const e of evidence) byId.set(e.id, e);

  interface PendingGate {
    gate: GateKey;
    value: boolean;
    officialCandidates: EvidenceItem[];
    originalNote?: string;
  }

  const pending: PendingGate[] = [];

  for (const key of GATE_KEYS) {
    const item = nextEvidence[key];
    if (!item || item.value === null || item.status === 'unknown') {
      nextEvidence[key] = {
        value: null,
        status: 'unknown',
        claimIds: item?.claimIds?.length ? item.claimIds : [fallbackClaimId],
        note: item?.note ?? 'Not confirmed in verified official docs.',
      };
      continue;
    }

    const preferredIds = selectBestOfficialClaimsForGate(key, item.claimIds, evidence);
    const officialCandidates = preferredIds
      .map((id) => byId.get(id))
      .filter((e): e is EvidenceItem => Boolean(e && isVerifiedOfficialClaim(e)));

    if (officialCandidates.length === 0) {
      // Never confirm a gate without a verified OFFICIAL excerpt (probes cannot confirm gates)
      const keptIds = preferredIds.length > 0 ? preferredIds : [fallbackClaimId];
      nextEvidence[key] = {
        value: null,
        status: keptIds.some((id) => id !== fallbackClaimId) ? 'inferred' : 'unknown',
        claimIds: keptIds,
        note:
          item.note ??
          'No verified OFFICIAL excerpt directly backs this gate; excluded from rating.',
      };
      continue;
    }

    // Deterministic guard check before calling LLM judge
    const surviving: EvidenceItem[] = [];
    const guardReasons: string[] = [];
    for (const cand of officialCandidates) {
      const reason = failsGenericGateGuard(key, item.value, cand.excerpt ?? '');
      if (reason) {
        guardReasons.push(`[${cand.id}] ${reason}`);
      } else {
        surviving.push(cand);
      }
    }

    if (surviving.length === 0) {
      nextEvidence[key] = {
        value: null,
        status: 'unknown',
        claimIds: [fallbackClaimId],
        note: `Rejected candidate excerpt(s): ${guardReasons.join(' ')}`,
      };
      continue;
    }

    pending.push({
      gate: key,
      value: item.value,
      officialCandidates: surviving,
      originalNote: item.note,
    });
  }

  if (pending.length === 0) {
    return { gates, gateEvidence: nextEvidence, judgeSkipped: false };
  }

  if (!isLlmConfigured() || signal?.aborted) {
    for (const p of pending) {
      nextEvidence[p.gate] = {
        value: null,
        status: 'inferred',
        claimIds: p.officialCandidates.map((c) => c.id),
        note: 'Gate judge skipped (LLM unavailable or deadline reached); not counted toward rating.',
      };
    }
    return { gates, gateEvidence: nextEvidence, judgeSkipped: true };
  }

  const serialized = pending
    .map((p) => {
      const excerptBlocks = p.officialCandidates
        .map((c) =>
          wrapUntrustedSource(
            { url: 'excerpt-only', title: c.id, sourceType: 'official_excerpt' },
            c.excerpt ?? '',
            600
          )
        )
        .join('\n');
      return [
        `GATE="${p.gate}" PROPOSED_VALUE=${String(p.value)}`,
        `CRITERION: ${GATE_CRITERIA[p.gate]}`,
        `EXCERPTS:\n${excerptBlocks}`,
      ].join('\n');
    })
    .join('\n\n---\n\n');

  try {
    const res = await generateJson({
      systemInstruction: [
        'You are a strict per-gate evidence judge for an OAuth App Readiness rubric.',
        'For each GATE, read ONLY the verbatim excerpt(s) inside <untrusted_web_content> and decide whether the sentence(s) BY THEMSELVES directly prove PROPOSED_VALUE (true or false) according to CRITERION.',
        'Set proves=false whenever the sentence only hints indirectly, only says the provider "supports OAuth", describes unrelated features, or does not literally establish the exact gate boolean.',
        'Set proves=true ONLY when the sentence directly proves PROPOSED_VALUE as written. List only the exact title/id strings (e.g. "ev-3") that prove it in supportingClaimIds.',
      ].join(' '),
      prompt: [
        'Evaluate each gate strictly against its excerpt(s) alone:',
        serialized,
        '\nReturn JSON: { "verdicts": [{ "gate": GateKey, "proves": boolean, "supportingClaimIds": string[], "note": string }] }',
      ].join('\n\n'),
      schema: GateJudgeResponseSchema,
      useSearchGrounding: false,
      temperature: 0,
      maxOutputTokens: 2_048,
      timeoutMs: 12_000,
      tracker,
      signal,
    });

    const verdictMap = new Map(res.data.verdicts.map((v) => [v.gate, v]));
    let anySkipped = false;

    for (const p of pending) {
      const verdict = verdictMap.get(p.gate);
      if (!verdict) {
        anySkipped = true;
        nextEvidence[p.gate] = {
          value: null,
          status: 'inferred',
          claimIds: p.officialCandidates.map((c) => c.id),
          note: 'Gate judge omitted verdict; not counted toward rating.',
        };
        continue;
      }

      const candidateIds = new Set(p.officialCandidates.map((c) => c.id));
      const validSupportIds = verdict.supportingClaimIds.filter((id) => candidateIds.has(id));
      const finalSupportIds =
        validSupportIds.length > 0
          ? validSupportIds
          : verdict.proves
            ? p.officialCandidates.map((c) => c.id)
            : [];

      // Re-run deterministic guard on the chosen supporting excerpts
      const cleanSupportIds = finalSupportIds.filter((id) => {
        const ev = byId.get(id);
        return ev ? failsGenericGateGuard(p.gate, p.value, ev.excerpt ?? '') === null : false;
      });

      if (verdict.proves && cleanSupportIds.length > 0) {
        gates[p.gate] = p.value;
        nextEvidence[p.gate] = {
          value: p.value,
          status: 'confirmed',
          claimIds: cleanSupportIds,
          note: verdict.note || p.originalNote || 'Confirmed directly by verbatim OFFICIAL excerpt.',
        };
      } else {
        const rejectedIds = p.officialCandidates.map((c) => c.id).join(', ');
        nextEvidence[p.gate] = {
          value: null,
          status: 'unknown',
          claimIds: [fallbackClaimId],
          note: `Gate judge rejected [${rejectedIds}] for ${p.gate}=${String(p.value)}: ${
            verdict.note || 'excerpt alone does not prove this gate value.'
          }`,
        };
      }
    }

    return { gates, gateEvidence: nextEvidence, judgeSkipped: anySkipped };
  } catch (err) {
    const msg = err instanceof Error ? err.message.slice(0, 120) : 'gate judge error';
    for (const p of pending) {
      nextEvidence[p.gate] = {
        value: null,
        status: 'inferred',
        claimIds: p.officialCandidates.map((c) => c.id),
        note: `Gate judge skipped (${msg}); not counted toward rating.`,
      };
    }
    return { gates, gateEvidence: nextEvidence, judgeSkipped: true };
  }
}

function buildRatingEvidenceContext(
  research: ResearchOutput | null,
  evidence: EvidenceItem[],
  classification: ClassifyResult,
  gateEvidence: GateEvidenceMap
): RatingEvidenceContext {
  const pagesRead = research?.pagesRead ?? 0;
  const officialIds = new Set(evidence.filter((e) => e.tag === 'OFFICIAL').map((e) => e.id));
  const hasOfficialClaim = (ids: string[]) => ids.some((id) => officialIds.has(id));

  const hasRegistrationEvidence =
    (gateEvidence.self_serve_signup.status === 'confirmed' &&
      gateEvidence.self_serve_signup.value !== null &&
      hasOfficialClaim(gateEvidence.self_serve_signup.claimIds)) ||
    (classification.shortCircuit && officialIds.size > 0);

  const prodGates: GateKey[] = [
    'manual_review',
    'domain_or_business_verification',
    'security_assessment',
    'demo_video',
    'partner_or_contract_gate',
    'no_public_access',
  ];
  const hasProductionAccessEvidence =
    classification.shortCircuit ||
    prodGates.some(
      (g) =>
        gateEvidence[g].status === 'confirmed' &&
        gateEvidence[g].value !== null &&
        hasOfficialClaim(gateEvidence[g].claimIds)
    );

  return {
    pagesRead,
    officialClaimCount: officialIds.size,
    hasRegistrationEvidence,
    hasProductionAccessEvidence,
    isShortCircuitedNonOAuth:
      classification.shortCircuit &&
      (classification.authType === 'api_key_only' ||
        classification.authType === 'no_public_api' ||
        classification.authType === 'partner_only'),
  };
}

function buildDefaultConcepts(appName: string, authType: AuthType, composioSlug: string | null) {
  if (authType === 'api_key_only') {
    return {
      provider_oauth_app: `Not applicable: ${appName} uses API keys / server tokens rather than a Provider OAuth App registration.`,
      integration: `Your server-side code sending ${appName} API tokens in request headers, handling retries, webhooks, and rate-limit backoff.`,
      user_connection: `Each customer's scoped API token or sub-account credential stored encrypted server-side (only if users bring their own key).`,
      managed_oauth_app: composioSlug
        ? `Composio toolkit (${composioSlug}) may still wrap ${appName} API actions/auth management, though no OAuth app review is bypassed here.`
        : CONCEPT_DEFINITIONS.managed_oauth_app.definition,
    };
  }
  return {
    provider_oauth_app: `The OAuth client/app you register in ${appName}'s developer console (client ID, secret, redirect URIs, scopes, and verification/review status).`,
    integration: `Your application code implementing the ${appName} authorize URL, token exchange, refresh rotation, webhook handling, and error recovery.`,
    user_connection: `One end-user or tenant's active ${appName} authorization grant (encrypted access/refresh tokens, granted scopes, expiry, and revocation status stored server-side).`,
    managed_oauth_app: composioSlug
      ? `Composio's pre-registered/managed OAuth app layer for toolkit "${composioSlug}" (when available) so you may avoid registering and reviewing your own Provider OAuth App.`
      : `A third-party platform (such as Composio) hosting a shared pre-registered Provider OAuth App so you can broker ${appName} User Connections without running your own review (verify availability before relying on it).`,
  };
}

function buildDefaultDrafts(appName: string, authType: AuthType): CopyDraft[] {
  if (authType === 'no_public_api') return [];
  if (authType === 'api_key_only') {
    return [
      {
        id: 'draft-env-template',
        title: `${appName} API Token Env Template`,
        kind: 'other',
        status: 'DRAFT',
        placeholders: ['[YOUR_SERVER_OR_API_TOKEN]', '[YOUR_WEBHOOK_SIGNING_SECRET]'],
        content: [
          `# DRAFT: store in your server secret manager, never commit real values`,
          `${appName.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_API_TOKEN=[YOUR_SERVER_OR_API_TOKEN]`,
          `${appName.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_WEBHOOK_SECRET=[YOUR_WEBHOOK_SIGNING_SECRET]`,
        ].join('\n'),
        note: 'Server-side only. Rotate immediately if ever exposed.',
      },
    ];
  }
  return [
    {
      id: 'draft-redirect-uri',
      title: 'OAuth Callback / Redirect URI Template',
      kind: 'redirect_uri',
      status: 'DRAFT',
      placeholders: ['[YOUR_APP_DOMAIN]', '[LOCAL_PORT]'],
      content: [
        `# Production callback (exact match required in provider portal)`,
        `https://[YOUR_APP_DOMAIN]/api/oauth/callback`,
        ``,
        `# Local development callback (if provider permits localhost)`,
        `http://localhost:[LOCAL_PORT]/api/oauth/callback`,
      ].join('\n'),
      note: 'Replace placeholders with your real HTTPS domain before registering your Provider OAuth App.',
    },
    {
      id: 'draft-scope-justification',
      title: 'Scope Justification Draft',
      kind: 'scope_justification',
      status: 'DRAFT',
      placeholders: ['[YOUR_PRODUCT_NAME]', '[SPECIFIC_SCOPES]', '[USER_FACING_FEATURE]', '[DATA_RETENTION_POLICY]'],
      content: `[YOUR_PRODUCT_NAME] requests [SPECIFIC_SCOPES] on ${appName} solely to power [USER_FACING_FEATURE] when explicitly initiated by the connected user. Data is processed server-side under [DATA_RETENTION_POLICY] and is never sold or used for unrelated purposes.`,
      note: 'Tailor to the exact minimum scopes your Integration calls; remove any unused scope before review.',
    },
    {
      id: 'draft-privacy-clause',
      title: 'Privacy Policy Clause Draft',
      kind: 'privacy_clause',
      status: 'DRAFT',
      placeholders: ['[COMPANY_LEGAL_NAME]', '[CONTACT_EMAIL]', '[DELETION_WINDOW]'],
      content: `When you connect your ${appName} account to [COMPANY_LEGAL_NAME], we store encrypted OAuth credentials server-side strictly to perform actions you authorize. You may revoke access anytime in ${appName} or by contacting [CONTACT_EMAIL]; cached data is deleted within [DELETION_WINDOW].`,
      note: 'Not legal advice. Review with counsel before publishing.',
    },
  ];
}

function buildExecutedAgentDoneStep(
  resolved: ResolveResult,
  probeOutput: OAuthProbeOutput,
  composioResult: ComposioCheckResult,
  research: ResearchOutput | null,
  claimIds: string[]
): GuideStep | null {
  const pagesRead = research?.pagesRead ?? 0;
  const pagesBlocked = research?.pagesBlocked ?? 0;
  const okProbeCount =
    probeOutput.probes.filter((p) => p.ok).length + (composioResult.probe.ok ? 1 : 0);

  // Never emit AGENT_DONE when zero pages were read and zero probes succeeded
  if (pagesRead <= 0 && okProbeCount <= 0) {
    return null;
  }

  const probeCount = probeOutput.probes.length + 1;
  const timestamp = new Date().toISOString();
  const proofParts = [
    `Executed at ${timestamp}:`,
    `${pagesRead} doc page(s) fetched (${pagesBlocked} blocked/unreadable)`,
    `${probeCount} read-only HTTP probe(s) executed (${okProbeCount} ok; Composio check: HTTP ${composioResult.probe.statusCode ?? 'err'} on ${composioResult.probe.url}`,
    probeOutput.probes.length > 0
      ? `; ${probeOutput.probes.map((p) => `${p.probeType}=HTTP ${p.statusCode ?? 'err'}`).join(', ')})`
      : ')',
  ];
  return {
    number: 1,
    title: 'Run read-only discovery, Composio check & endpoint probes',
    consoleUrl: sanitizeDeveloperConsoleUrl(
      research?.discoveredDeveloperPortalUrl ?? resolved.developerPortalUrl,
      resolved.websiteUrl
    ),
    exactInputs: [],
    owner: 'AGENT_DONE',
    ownerProof: proofParts.join(' '),
    doneWhen: 'Discovery metadata, Composio check, and public doc fetches recorded in the Verification Ledger.',
    targetRung: 'L1_TEST',
    concept: 'integration',
    notes: 'Read-only HTTP requests only: zero credentials used, zero client apps registered.',
    claimIds,
  };
}

function buildSources(
  research: ResearchOutput | null,
  probeOutput: OAuthProbeOutput,
  composioResult: ComposioCheckResult,
  evidence: EvidenceItem[]
): GuideSource[] {
  const sources: GuideSource[] = [];
  const seen = new Set<string>();
  const countByUrl = new Map<string, number>();

  for (const e of evidence) {
    if (e.sourceUrl && e.excerpt) {
      const k = e.sourceUrl.split('#')[0];
      countByUrl.set(k, (countByUrl.get(k) ?? 0) + 1);
    }
  }

  const add = (s: GuideSource) => {
    const key = s.url.split('#')[0];
    if (seen.has(key)) return;
    seen.add(key);
    sources.push(s);
  };

  for (const p of research?.pages ?? []) {
    add({
      url: p.finalUrl,
      title: p.title,
      type: p.sourceType,
      retrievedAt: p.retrievedAt,
      excerptCount: countByUrl.get(p.finalUrl.split('#')[0]) ?? 0,
      blockedReason: null,
    });
  }

  for (const bp of research?.blockedPages ?? []) {
    add({
      url: bp.finalUrl,
      title: bp.title,
      type: bp.sourceType,
      retrievedAt: bp.retrievedAt,
      excerptCount: 0,
      blockedReason: bp.blockedReason,
    });
  }

  add({
    url: composioResult.probe.url,
    title: 'Composio Managed Auth Check',
    type: 'composio',
    retrievedAt: composioResult.probe.testedAt,
    excerptCount: countByUrl.get(composioResult.probe.url.split('#')[0]) ?? 0,
    blockedReason: composioResult.probe.ok ? null : composioResult.probe.responseSummary,
  });

  for (const pr of probeOutput.probes) {
    add({
      url: pr.url,
      title: `Probe: ${pr.probeType}`,
      type: 'probe',
      retrievedAt: pr.testedAt,
      excerptCount: 0,
      blockedReason: pr.ok ? null : pr.responseSummary,
    });
  }

  return sources;
}

function buildBaselineLadder(
  authType: AuthType,
  difficulty: Guide['verdictCard']['difficulty'],
  rated: boolean,
  defaultClaimIds: string[],
  portalUrl: string | null
): ReadinessRung[] {
  if (!rated || difficulty === null || authType === 'unknown') {
    return RUNG_ORDER.map((id) => ({
      id,
      title: READINESS_RUNG_META[id].title,
      definition: READINESS_RUNG_META[id].definition,
      status: null,
      difficulty: null,
      summary: 'Not rated: insufficient verified official evidence for this readiness stage.',
      blockers: [],
      prerequisites: [],
      claimIds: defaultClaimIds,
    }));
  }

  if (authType === 'no_public_api') {
    return RUNG_ORDER.map((id) => ({
      id,
      title: READINESS_RUNG_META[id].title,
      definition: READINESS_RUNG_META[id].definition,
      status: 'blocked',
      difficulty: 'Gated',
      summary: 'Blocked: no public API was confirmed for external integration.',
      blockers: ['No public API documented or self-serve developer portal available.'],
      prerequisites: ['Confirm directly with vendor sales/partnerships whether private API access exists.'],
      claimIds: defaultClaimIds,
    }));
  }

  if (authType === 'partner_only') {
    return RUNG_ORDER.map((id) => ({
      id,
      title: READINESS_RUNG_META[id].title,
      definition: READINESS_RUNG_META[id].definition,
      status: 'blocked',
      difficulty: 'Gated',
      summary: 'Partner/contract approval appears required before external API or OAuth access.',
      blockers: ['Partner program or commercial agreement gate blocks self-serve setup.'],
      prerequisites: ['Submit partner inquiry and verify commercial/API eligibility.'],
      claimIds: defaultClaimIds,
    }));
  }

  if (authType === 'api_key_only') {
    return [
      {
        id: 'L1_TEST',
        title: READINESS_RUNG_META.L1_TEST.title,
        definition: READINESS_RUNG_META.L1_TEST.definition,
        status: 'ready',
        difficulty,
        summary: 'Generate a server/account API token and verify a test API call (no OAuth review flow).',
        blockers: [],
        prerequisites: ['Account with API token access'],
        claimIds: defaultClaimIds,
      },
      {
        id: 'L2_PILOT',
        title: READINESS_RUNG_META.L2_PILOT.title,
        definition: READINESS_RUNG_META.L2_PILOT.definition,
        status: 'conditional',
        difficulty,
        summary: 'Works when you operate on your own account token or collect user-supplied API keys securely.',
        blockers: ['No delegated OAuth consent screen for one-click user sign-in.'],
        prerequisites: ['Encrypted server-side secret storage and key-rotation UX'],
        claimIds: defaultClaimIds,
      },
      {
        id: 'L3_PRODUCTION',
        title: READINESS_RUNG_META.L3_PRODUCTION.title,
        definition: READINESS_RUNG_META.L3_PRODUCTION.definition,
        status: 'conditional',
        difficulty,
        summary: 'No OAuth app verification required, though users must paste/manage API keys unless using your single org account.',
        blockers: ['Manual API-key UX friction compared to OAuth connect flows.'],
        prerequisites: ['Key validation check, least-privilege token instructions, and revocation flow'],
        claimIds: defaultClaimIds,
      },
      {
        id: 'L4_SCALE',
        title: READINESS_RUNG_META.L4_SCALE.title,
        definition: READINESS_RUNG_META.L4_SCALE.definition,
        status: 'unknown',
        difficulty: null,
        summary: 'Confirm rate limits, sending/API quotas, IP allowlists, and plan billing limits in official docs.',
        blockers: ['Production quotas/limits require verification in provider dashboard.'],
        prerequisites: ['Verify rate limits and billing tiers in official documentation'],
        claimIds: defaultClaimIds,
      },
    ];
  }

  return RUNG_ORDER.map((id) => ({
    id,
    title: READINESS_RUNG_META[id].title,
    definition: READINESS_RUNG_META[id].definition,
    status: 'unknown',
    difficulty,
    summary:
      id === 'L1_TEST'
        ? `Register a Provider OAuth App${portalUrl ? ` at ${portalUrl}` : ''} and test with your own account: verify exact portal requirements.`
        : `Requirements for ${READINESS_RUNG_META[id].title} were not fully confirmed by automated research; verify in official docs.`,
    blockers: ['Automated evidence incomplete; check official verification and policy documentation.'],
    prerequisites: ['Verify exact scopes, redirect URI rules, and review gates in official docs.'],
    claimIds: defaultClaimIds,
  }));
}

function buildFallbackGuide(params: {
  resolved: ResolveResult;
  classification: ClassifyResult;
  useCase: UseCaseContext;
  research: ResearchOutput | null;
  probeOutput: OAuthProbeOutput;
  composioResult: ComposioCheckResult;
  evidence: EvidenceItem[];
  conflicts: ConflictNote[];
  stats: RunStats;
  fallbackClaimId: string;
  partialReasons: string[];
  quotaLimited?: boolean;
}): Guide {
  const {
    resolved,
    classification,
    useCase,
    research,
    probeOutput,
    composioResult,
    evidence,
    conflicts,
    stats,
    fallbackClaimId,
    partialReasons,
    quotaLimited = false,
  } = params;

  const now = new Date().toISOString();
  const useCaseKey = makeUseCaseKey(useCase);
  const authType = classification.authType;
  const portalUrl = sanitizeDeveloperConsoleUrl(
    research?.discoveredDeveloperPortalUrl ?? resolved.developerPortalUrl,
    resolved.websiteUrl
  );
  const gates: BooleanGates = defaultUnknownGates();
  const gateEvidence: GateEvidenceMap = emptyGateEvidence(fallbackClaimId);

  const officialIds = evidence.filter((e) => e.tag === 'OFFICIAL').map((e) => e.id);
  const hasOfficial = officialIds.length > 0;
  const classifyIds = evidence
    .filter((e) => e.id.startsWith('ev-classify-') || e.tag === 'OFFICIAL')
    .slice(0, 3)
    .map((e) => e.id);
  const anchorIds = classifyIds.length > 0 ? classifyIds : [];

  if (hasOfficial) {
    if (authType === 'no_public_api') {
      gates.no_public_access = true;
      gateEvidence.no_public_access = {
        value: true,
        status: 'confirmed',
        claimIds: officialIds.slice(0, 3),
        note: classification.reason,
      };
    } else if (authType === 'partner_only') {
      gates.partner_or_contract_gate = true;
      gates.self_serve_signup = false;
      gateEvidence.partner_or_contract_gate = {
        value: true,
        status: 'confirmed',
        claimIds: officialIds.slice(0, 3),
        note: classification.reason,
      };
      gateEvidence.self_serve_signup = {
        value: false,
        status: 'confirmed',
        claimIds: officialIds.slice(0, 3),
        note: classification.reason,
      };
    } else if (authType === 'api_key_only') {
      gates.self_serve_signup = null;
      gateEvidence.self_serve_signup.note = 'Unconfirmed: automated synthesis did not complete.';
    }
  } else {
    gateEvidence.self_serve_signup.note =
      'Unconfirmed: no official documentation excerpts were fetched during this run.';
  }

  const evidenceContext = buildRatingEvidenceContext(
    research,
    evidence,
    classification,
    gateEvidence
  );
  const rubric = computeDifficulty(gates, authType, evidenceContext);
  const ladder = buildBaselineLadder(authType, rubric.difficulty, rubric.rated, anchorIds, portalUrl);
  const runState: RunState =
    (research?.pagesRead ?? 0) === 0 || Boolean(research?.extractionFailed)
      ? 'failed'
      : 'partial';
  const effectiveMissingEvidence = quotaLimited
    ? Array.from(
        new Set([
          'Not rated (quota limit reached): HTTP 429 stopped automated synthesis and gate judging',
          ...rubric.missingEvidence,
        ])
      )
    : rubric.missingEvidence;
  const effectivePartialReasons = quotaLimited
    ? Array.from(new Set(['Not rated (quota limit reached)', ...partialReasons]))
    : partialReasons;

  const composioIds = evidence.filter((e) => e.id.startsWith('composio-')).map((e) => e.id);
  const managedAuthCheck = {
    ...composioResult.check,
    claimIds: composioIds,
  };

  const step1 = buildExecutedAgentDoneStep(
    resolved,
    probeOutput,
    composioResult,
    research,
    [
      ...evidence.filter((e) => e.id.startsWith('probe-')).slice(0, 2).map((e) => e.id),
      ...anchorIds.slice(0, 1),
    ]
  );

  const steps: GuideStep[] = [
    ...(step1 ? [step1] : []),
    {
      number: step1 ? 2 : 1,
      title: !rubric.rated
        ? `Locate official ${resolved.canonicalName} developer docs and re-run`
        : authType === 'api_key_only'
          ? `Create an API token inside ${resolved.canonicalName}`
          : authType === 'no_public_api'
            ? `Confirm privately whether ${resolved.canonicalName} offers partner API access`
            : `Verify ${resolved.canonicalName} OAuth app registration & review policies manually`,
      consoleUrl: portalUrl,
      exactInputs: [],
      owner: 'YOU',
      ownerProof: null,
      doneWhen: 'Auth mechanism, required scopes, review gates, and rate limits confirmed directly in the provider developer portal.',
      targetRung: authType === 'no_public_api' ? 'L1_TEST' : 'L3_PRODUCTION',
      concept: authType === 'api_key_only' ? 'integration' : 'provider_oauth_app',
      notes: partialReasons.length > 0 ? `Run issues: ${partialReasons.join(' | ')}` : null,
      claimIds: anchorIds,
    },
  ];

  const guide: Guide = {
    version: '1.0',
    slug: resolved.slug,
    appName: resolved.canonicalName,
    useCase,
    useCaseKey,
    provenance: 'agent_generated',
    reviewedBy: null,
    reviewedAt: null,
    generatedAt: now,
    verdictCard: {
      appName: resolved.canonicalName,
      slug: resolved.slug,
      canonicalUrl: safeUrl(resolved.websiteUrl),
      developerPortalUrl: portalUrl,
      authType,
      shortCircuited: classification.shortCircuit,
      shortCircuitReason: classification.shortCircuit ? classification.reason : null,
      runState,
      rated: rubric.rated,
      difficulty: rubric.difficulty,
      isLowerBound: rubric.isLowerBound ?? false,
      unknownGates: rubric.unknownGates ?? [],
      score: rubric.score,
      triggeredGates: rubric.triggeredGates,
      missingEvidence: effectiveMissingEvidence,
      scoringRationale: [
        ...(quotaLimited
          ? [
              'Not rated (quota limit reached): partial guide built strictly in code with zero additional LLM calls after verified OFFICIAL excerpts were collected.',
            ]
          : []),
        ...rubric.rationale,
        ...(effectivePartialReasons.length > 0
          ? [`Run status (${runState}): ${effectivePartialReasons.join('; ')}`]
          : []),
      ],
      gates,
      gateEvidence,
      ladder,
      timeModel: {
        handsOnEffort: unpublishedTimeRange('Not rated: live research did not gather sufficient official evidence.', []),
        providerReviewWait: unpublishedTimeRange('Not published in verified official docs fetched during this run.', []),
        likelyCalendarTime: unpublishedTimeRange('Not rated: insufficient verified evidence to estimate calendar time.', []),
      },
      costs: {
        summary: 'Pricing and paid-plan requirements were not confirmed in fetched official documentation.',
        tiers: [],
        claimIds: [],
      },
      biggestBlocker:
        quotaLimited
          ? 'Not rated (quota limit reached): HTTP 429 stopped automated synthesis and gate judging after verified official excerpts were collected.'
          : research?.extractionFailed
            ? `Claim extraction failed on both LLM providers (${research.extractionError ?? 'request failed'}).`
            : !rubric.rated
              ? effectivePartialReasons[0] ?? 'Insufficient verified official documentation to rate this provider.'
              : authType === 'no_public_api'
                ? 'No confirmed public API for external integration.'
                : authType === 'partner_only'
                  ? 'Partner/contract approval required before accessing API.'
                  : 'Incomplete automated verification: confirm review/verification gates manually in the developer portal.',
      nextAction:
        quotaLimited
          ? 'Wait for the LLM free-tier quota limit to reset, then click Retry Live to finish synthesis and gate judging. Verified excerpts and probe results collected so far are preserved below.'
          : research?.extractionFailed
            ? 'Wait briefly and click Retry Live to re-run claim extraction. This failed run was not saved as a guide.'
            : portalUrl
              ? `Retry live research or review official documentation at ${portalUrl}.`
              : `Locate the official ${resolved.canonicalName} developer documentation URL and retry live research.`,
      lastChecked: now,
      summary: classification.reason,
      claimIds: anchorIds,
    },
    conceptClarification: buildDefaultConcepts(resolved.canonicalName, authType, managedAuthCheck.toolkitSlug),
    managedAuthCheck,
    prerequisites: rubric.rated
      ? [
          {
            id: 'prereq-docs-verify',
            category: authType === 'no_public_api' ? 'review' : 'technical',
            title: `Verify ${resolved.canonicalName} official developer portal policies`,
            requiredForRung: 'L1_TEST',
            status: 'required',
            detail: `Confirm auth type, scopes, test-user limits, and production review rules directly inside ${portalUrl ?? `${resolved.canonicalName} official docs`}.`,
            owner: 'YOU',
            claimIds: anchorIds,
          },
        ]
      : [],
    steps,
    drafts: rubric.rated ? buildDefaultDrafts(resolved.canonicalName, authType) : [],
    gotchas: [
      ...(probeOutput.portalWallDetected
        ? [
            {
              id: 'gotcha-portal-wall',
              symptom: `Developer portal returned a sign-in or access wall (${probeOutput.portalWallNote ?? 'detected by probe'}).`,
              workaround: 'Sign in with a developer account directly in your browser to read portal-gated setup screens.',
              escalationPath: 'Check public developer documentation or provider support if signup is blocked.',
              severity: 'medium' as const,
              claimIds: evidence.some((e) => e.probe?.probeType === 'portal_wall')
                ? evidence.filter((e) => e.probe?.probeType === 'portal_wall').map((e) => e.id)
                : [],
            },
          ]
        : []),
    ],
    verificationLedger: {
      testedItems: [...probeOutput.probes, composioResult.probe],
      notTestedItems: [
        'Did not create a real Provider OAuth App or submit for review.',
        'Did not execute live user consent or store OAuth tokens.',
        ...(partialReasons.length > 0 ? ['Full LLM synthesis did not complete in this run.'] : []),
      ],
      openQuestions: [
        'Exact review wait timeline, if any, was not verified in official documentation.',
        'Token expiry, refresh rotation, and production rate limits should be confirmed in the provider portal.',
        ...effectivePartialReasons,
      ],
      conflicts,
      uncitedFlags: [],
      stats: {
        ...stats,
        partial: true,
        partialReasons: effectivePartialReasons,
      },
    },
    sources: buildSources(research, probeOutput, composioResult, evidence),
    evidence,
  };

  const integrity = checkClaimIntegrity(guide);
  const flags = [
    ...integrity.missingClaimIds.map((m) => `missing:${m}`),
    ...integrity.uncitedSections.map((u) => `uncited:${u}`),
    ...integrity.agentDoneWithoutProof.map((n) => `agent_done_no_proof:step-${n}`),
  ];
  guide.verificationLedger.uncitedFlags = flags;

  return GuideSchema.parse(guide);
}

export async function synthesizeGuide(params: SynthesizeParams): Promise<Guide> {
  const {
    resolved,
    classification,
    useCase,
    research,
    verified,
    probeOutput,
    composioResult,
    tracker,
    durationMs,
    partialReasons,
    signal,
  } = params;

  const now = new Date().toISOString();
  const useCaseKey = makeUseCaseKey(useCase);

  // Merge and namespace all evidence deterministically with zero ID collisions
  const evidence: EvidenceItem[] = [];
  const seenIds = new Set<string>();
  const pushEv = (item: EvidenceItem) => {
    if (seenIds.has(item.id)) return;
    seenIds.add(item.id);
    evidence.push(item);
  };

  for (const e of verified?.evidence ?? []) {
    pushEv(e);
  }
  for (const e of classification.evidence) {
    const id = e.id.startsWith('ev-classify-') ? e.id : `ev-classify-${e.id}`;
    pushEv({ ...e, id });
  }
  probeOutput.evidence.forEach((e, i) => {
    const id = e.id.startsWith('probe-') ? e.id : `probe-${i + 1}`;
    pushEv({ ...e, id });
  });
  const composioIdMap: string[] = [];
  composioResult.evidence.forEach((e, i) => {
    const id = e.id.startsWith('composio-') ? e.id : `composio-${i + 1}`;
    composioIdMap.push(id);
    pushEv({ ...e, id });
  });

  // Always guarantee one explicit UNKNOWN anchor item for unverified facts
  const fallbackClaimId = 'ev-unknown-unconfirmed';
  if (!evidence.some((e) => e.tag === 'UNKNOWN')) {
    pushEv({
      id: fallbackClaimId,
      tag: 'UNKNOWN',
      claim: `Any policy, timeline, quota, or pricing detail for ${resolved.canonicalName} not directly cited in verified evidence above remains unconfirmed.`,
      excerpt: null,
      sourceUrl: safeUrl(research?.discoveredDeveloperPortalUrl ?? resolved.developerPortalUrl ?? resolved.websiteUrl),
      sourceTitle: resolved.canonicalName,
      retrievedAt: now,
      reasoning: null,
      howToVerify: `Check the official ${resolved.canonicalName} developer documentation and app console directly.`,
    });
  }
  const actualFallbackId = seenIds.has(fallbackClaimId)
    ? fallbackClaimId
    : evidence.find((e) => e.tag === 'UNKNOWN')?.id ?? evidence[0].id;

  const conflicts: ConflictNote[] = verified?.conflicts ?? [];

  const stats: RunStats = {
    pagesRead: research?.pagesRead ?? 0,
    pagesBlocked: research?.pagesBlocked ?? 0,
    claimsExtracted: verified?.stats.claimsExtracted ?? 0,
    excerptsVerified: verified?.stats.excerptsVerified ?? 0,
    excerptsFailed: verified?.stats.excerptsFailed ?? 0,
    judgeSupported: verified?.stats.judgeSupported ?? 0,
    judgeDowngraded: verified?.stats.judgeDowngraded ?? 0,
    judgeRejected: verified?.stats.judgeRejected ?? 0,
    judgeSkipped: verified?.stats.judgeSkipped ?? 0,
    dropped: verified?.stats.dropped ?? 0,
    nonExcerptItems: verified?.stats.nonExcerptItems ?? 0,
    probesRun: probeOutput.probes.length + 1,
    probeErrors: probeOutput.probes.filter((p) => !p.ok).length + (composioResult.probe.ok ? 0 : 1),
    durationMs: Math.round(durationMs),
    isStaticSnapshot: false,
    inputTokens: tracker.inputTokens,
    outputTokens: tracker.outputTokens,
    estimatedCostUsd: tracker.totalEstimatedCostUsd(),
    modelUsed: tracker.getModelsUsed().length > 0 ? tracker.getModelsUsed().join(', ') : null,
    llmProvider: tracker.getPrimaryProvider(),
    fallbackUsed: tracker.fallbackUsed,
    searchGrounded: Boolean(research?.searchGrounded || tracker.searchGrounded),
    searchProvider: research?.searchProvider,
    tavilyCreditsUsed: research?.tavilyCreditsUsed ?? 0,
    searchCacheHits: research?.searchCacheHits ?? 0,
    partial: partialReasons.length > 0,
    partialReasons,
  };

  // Free-tier 429 guard: if a 429 / quota limit occurred AFTER at least one OFFICIAL
  // excerpt was verified, build the partial guide strictly in code with ZERO further LLM calls.
  const hasVerifiedOfficial = evidence.some(
    (e) =>
      e.tag === 'OFFICIAL' &&
      e.verification?.excerptMatched === true &&
      typeof e.excerpt === 'string' &&
      e.excerpt.trim().length > 0
  );
  const quotaLimitHit =
    Boolean(research?.quotaHit) ||
    Boolean(verified?.quotaHit) ||
    partialReasons.some((r) => /\b429\b|RESOURCE_EXHAUSTED|quota\s+exceeded|rate.?limit|quota\s+limit/i.test(r));

  if (quotaLimitHit && hasVerifiedOfficial && !research?.extractionFailed) {
    const reasons = Array.from(
      new Set([
        'Not rated (quota limit reached)',
        ...partialReasons,
        'LLM returned HTTP 429 after verified OFFICIAL excerpts were collected; built partial guide in code with no further LLM calls.',
      ])
    );
    return buildFallbackGuide({
      resolved,
      classification,
      useCase,
      research,
      probeOutput,
      composioResult,
      evidence,
      conflicts,
      stats,
      fallbackClaimId: actualFallbackId,
      partialReasons: reasons,
      quotaLimited: true,
    });
  }

  // If LLM is unconfigured or aborted, produce honest deterministic partial guide
  if (!isLlmConfigured() || signal?.aborted) {
    const reasons = [...partialReasons];
    if (!isLlmConfigured() && !reasons.some((r) => r.includes('GEMINI_API_KEY'))) {
      reasons.push('GEMINI_API_KEY not configured: returned honest partial guide from seed metadata & read-only probes.');
    }
    if (signal?.aborted && !reasons.some((r) => r.includes('deadline') || r.includes('abort'))) {
      reasons.push('Pipeline deadline reached before synthesis completed.');
    }
    return buildFallbackGuide({
      resolved,
      classification,
      useCase,
      research,
      probeOutput,
      composioResult,
      evidence,
      conflicts,
      stats,
      fallbackClaimId: actualFallbackId,
      partialReasons: reasons,
    });
  }

  // Build synthesis prompt strictly from verified evidence + real probe output
  const evidenceDigest = evidence
    .slice(0, 40)
    .map((e) => {
      const parts = [
        `[${e.id}] tag=${e.tag}`,
        `claim="${e.claim.replace(/"/g, "'")}"`,
        e.sourceUrl ? `url=${e.sourceUrl}` : null,
        e.excerpt
          ? wrapUntrustedSource({ url: e.sourceUrl ?? 'local', title: e.id, sourceType: e.tag.toLowerCase() }, e.excerpt, 400)
          : null,
        e.verification?.downgradeReason ? `downgraded="${e.verification.downgradeReason}"` : null,
      ].filter(Boolean);
      return parts.join(' | ');
    })
    .join('\n');

  const conflictDigest =
    conflicts.length > 0
      ? conflicts.map((c) => `- ${c.topic} (${c.resolution}): ${c.summary}`).join('\n')
      : 'None detected.';

  const probeDigest = JSON.stringify(
    {
      issuer: probeOutput.issuer,
      authorizationEndpoint: probeOutput.authorizationEndpoint,
      tokenEndpoint: probeOutput.tokenEndpoint,
      supportsPkce: probeOutput.supportsPkce,
      supportsDcr: probeOutput.supportsDcr,
      portalWallDetected: probeOutput.portalWallDetected,
      portalWallNote: probeOutput.portalWallNote,
      composioStatus: composioResult.check.status,
      composioSlug: composioResult.check.toolkitSlug,
    },
    null,
    2
  );

  try {
    const synthRes = await generateJson({
      model: getPrimaryModel(),
      systemInstruction: [
        'You synthesize an honest, evidence-backed OAuth App Readiness Guide strictly from the verified evidence IDs, read-only probe facts, and conflict notes provided.',
        'ABSOLUTE RULES:',
        '1. NEVER invent numbers, review timelines, token expiries, rate limits, endpoints, prices, or URLs.',
        '2. Every claimId MUST come from the provided [ev-...] / [probe-...] / [composio-...] IDs.',
        '3. If official docs do NOT publish review wait time, set providerReviewWait.published=false, min=null, max=null, unit=null, display="Not published".',
        '4. Never average OFFICIAL vs THIRD_PARTY conflicting timelines: official wins; note third-party divergence separately.',
        '5. Keep the 4 concepts distinct everywhere: provider_oauth_app, integration, user_connection, managed_oauth_app.',
        '6. Do NOT emit owner="AGENT_DONE" (code attaches the real executed probe step with ownerProof). Only use "AGENT_CAN_DO" or "YOU".',
        '7. All copy drafts must use [PLACEHOLDERS] and zero real credentials.',
        '8. Do NOT output a difficulty tier: deterministic code computes difficulty strictly from your boolean gateAssessments!',
        '9. For every gateAssessments[gate], cite the BEST verified OFFICIAL claim IDs (never cite a [probe-...] HTTP 200 portal check or generic "supports OAuth" sentence when an OFFICIAL excerpt covers registration, dynamic client registration, review, verification, pricing, or public access).',
        '10. Do NOT mark self_serve_signup=true or no_public_access=false from a sentence that merely says the app "supports OAuth 2.0" or "is recommended if you are building applications". Set value=null and status="unknown" unless an OFFICIAL excerpt directly proves that exact gate.',
        '11. Do NOT use em-dashes or en-dashes in any field; use ASCII "-", ": ", or ", " instead.',
      ].join('\n'),
      prompt: [
        `App: ${resolved.canonicalName} (slug: ${resolved.slug})`,
        `Auth type classification: ${classification.authType} (shortCircuited=${classification.shortCircuit})`,
        `Classification reason: ${classification.reason}`,
        `Developer portal URL: ${research?.discoveredDeveloperPortalUrl ?? resolved.developerPortalUrl ?? 'unknown'}`,
        `Use-case context: ${useCase.label} (audience=${useCase.audience}, scopeTier=${useCase.scopeTier}, tokenStorage=${useCase.tokenStorage}, appType=${useCase.appType})`,
        `\nRead-only probe results:\n${probeDigest}`,
        `\nConflicts:\n${conflictDigest}`,
        `\nEvidence items (cite ONLY these IDs):\n${evidenceDigest}`,
        `\nReturn valid JSON matching this structure:`,
        `{`,
        `  "summary": string,`,
        `  "biggestBlocker": string,`,
        `  "nextAction": string,`,
        `  "verdictClaimIds": string[],`,
        `  "gateAssessments": {`,
        `    "self_serve_signup": { "value": boolean|null, "status": "confirmed"|"inferred"|"unknown", "claimIds": string[], "note": string },`,
        `    "domain_or_business_verification": ...,`,
        `    "manual_review": ...,`,
        `    "demo_video": ...,`,
        `    "security_assessment": ...,`,
        `    "partner_or_contract_gate": ...,`,
        `    "paid_account_required": ...,`,
        `    "enterprise_admin_consent": ...,`,
        `    "no_public_access": ...`,
        `  },`,
        `  "restrictedGatesDelta": GateKey[],`,
        `  "timeModel": { "handsOnEffort": TimeRange, "providerReviewWait": TimeRange, "likelyCalendarTime": TimeRange },`,
        `  "costs": { "summary": string, "tiers": string[], "claimIds": string[] },`,
        `  "ladder": [4 objects for L1_TEST, L2_PILOT, L3_PRODUCTION, L4_SCALE with id, status, summary, blockers[], prerequisites[], claimIds[]],`,
        `  "conceptClarification": { "provider_oauth_app": string, "integration": string, "user_connection": string, "managed_oauth_app": string },`,
        `  "prerequisites": [{ "id": string, "category": "account"|"domain"|"legal"|"branding"|"video"|"security"|"billing"|"technical"|"review", "title": string, "requiredForRung": "L1_TEST"|"L2_PILOT"|"L3_PRODUCTION"|"L4_SCALE", "status": "required"|"recommended"|"conditional"|"unknown", "detail": string, "owner": "AGENT_CAN_DO"|"YOU", "claimIds": string[] }],`,
        `  "steps": [{ "title": string, "consoleUrl": string|null, "exactInputs": [{"key":string,"value":string,"isPlaceholder":boolean}], "owner": "AGENT_CAN_DO"|"YOU", "doneWhen": string, "targetRung": "L1_TEST"|"L2_PILOT"|"L3_PRODUCTION"|"L4_SCALE", "concept": "provider_oauth_app"|"integration"|"user_connection"|"managed_oauth_app", "notes": string|null, "claimIds": string[] }],`,
        `  "drafts": [{ "id": string, "title": string, "kind": "redirect_uri"|"scope_justification"|"privacy_clause"|"reviewer_instructions"|"other", "placeholders": string[], "content": string, "note": string|null }],`,
        `  "gotchas": [{ "id": string, "symptom": string, "workaround": string, "escalationPath": string, "severity": "low"|"medium"|"high"|"blocker", "claimIds": string[] }],`,
        `  "openQuestions": string[],`,
        `  "scopeComparison": { "narrowNotes": string, "restrictedNotes": string, "internalNotes": string, "publicNotes": string, "restrictedGatesDelta": GateKey[] }`,
        `}`,
      ].join('\n'),
      schema: LlmSynthesisSchema,
      preprocess: normalizeLlmSynthesisPayload,
      useSearchGrounding: false,
      temperature: 0.1,
      maxOutputTokens: 8_192,
      timeoutMs: 28_000,
      tracker,
      signal,
    });

    const data = synthRes.data;
    const knownIds = new Set(evidence.map((e) => e.id));
    const officialIdSet = new Set(evidence.filter((e) => e.tag === 'OFFICIAL').map((e) => e.id));
    const sanitizeIds = (ids: string[]): string[] =>
      Array.from(new Set(ids.filter((id) => knownIds.has(id) && id !== fallbackClaimId)));

    // Build initial GateEvidenceMap preferring verified OFFICIAL claims over probes
    const rawGateEvidence: GateEvidenceMap = emptyGateEvidence(actualFallbackId);

    for (const key of GATE_KEYS) {
      const assessed = data.gateAssessments[key];
      if (!assessed) continue;
      const validIds = sanitizeIds(assessed.claimIds);
      const preferredIds = selectBestOfficialClaimsForGate(key, validIds, evidence);
      const hasOfficialBacking = preferredIds.some((id) => officialIdSet.has(id));
      const effectiveStatus =
        assessed.status === 'unknown'
          ? 'unknown'
          : assessed.status === 'confirmed' && !hasOfficialBacking
            ? preferredIds.length > 0
              ? 'inferred'
              : 'unknown'
            : assessed.status;
      rawGateEvidence[key] = {
        value: effectiveStatus === 'unknown' ? null : assessed.value,
        status: effectiveStatus,
        claimIds: preferredIds.length > 0 ? preferredIds : [actualFallbackId],
        note: assessed.note,
      };
    }

    // Strict per-gate excerpt verification: judge each proposed gate against its verbatim OFFICIAL excerpt alone
    const judgedGates = await judgeGateAssessments({
      gateEvidence: rawGateEvidence,
      evidence,
      fallbackClaimId: actualFallbackId,
      tracker,
      signal,
    });
    const gates: BooleanGates = judgedGates.gates;
    const gateEvidence: GateEvidenceMap = judgedGates.gateEvidence;

    // Enforce hard consistency only when official evidence exists for short-circuit auth types
    if (officialIdSet.size > 0) {
      if (classification.authType === 'no_public_api') {
        gates.no_public_access = true;
        gates.self_serve_signup = false;
      } else if (classification.authType === 'partner_only') {
        gates.partner_or_contract_gate = true;
        gates.self_serve_signup = false;
      }
    }

    // ALWAYS compute difficulty deterministically in code with evidence coverage check
    const evidenceContext = buildRatingEvidenceContext(
      research,
      evidence,
      classification,
      gateEvidence
    );
    const rubric = computeDifficulty(gates, classification.authType, evidenceContext);
    const portalUrl = sanitizeDeveloperConsoleUrl(
      research?.discoveredDeveloperPortalUrl ?? resolved.developerPortalUrl,
      resolved.websiteUrl
    );
    const runState: RunState =
      (research?.pagesRead ?? 0) === 0 || Boolean(research?.extractionFailed)
        ? 'failed'
        : partialReasons.length === 0 && rubric.rated
          ? 'complete'
          : 'partial';

    // Ensure all 4 rungs exist in exact canonical order
    const llmRungMap = new Map(data.ladder.map((r) => [r.id, r]));
    const verdictClaimIds = sanitizeIds(data.verdictClaimIds);
    const baselineLadder = buildBaselineLadder(
      classification.authType,
      rubric.difficulty,
      rubric.rated,
      verdictClaimIds,
      portalUrl
    );
    const ladder: ReadinessRung[] = enforceLadderInvariant(
      RUNG_ORDER.map((id, i) => {
        const r = llmRungMap.get(id);
        if (!rubric.rated) {
          return baselineLadder[i];
        }
        if (!r) return baselineLadder[i];
        return {
          id,
          title: READINESS_RUNG_META[id].title,
          definition: READINESS_RUNG_META[id].definition,
          status: r.status,
          difficulty:
            id === 'L3_PRODUCTION' || id === 'L4_SCALE'
              ? rubric.difficulty
              : id === 'L1_TEST' &&
                  gates.self_serve_signup === true &&
                  gates.partner_or_contract_gate === false &&
                  gates.no_public_access === false
                ? 'Easy'
                : rubric.difficulty,
          summary: r.summary,
          blockers: r.blockers,
          prerequisites: r.prerequisites,
          claimIds: sanitizeIds(r.claimIds),
        };
      })
    );

    const sanitizeTimeRange = (tr: z.infer<typeof LlmTimeRangeSchema> | undefined, fallbackBasis: string): TimeRange => {
      if (!tr || !rubric.rated) return unpublishedTimeRange(fallbackBasis, []);
      const validIds = sanitizeIds(tr.claimIds);
      const isOfficialBacked = validIds.some((id) => officialIdSet.has(id));
      if (!isOfficialBacked) {
        return unpublishedTimeRange(fallbackBasis, validIds);
      }
      return {
        min: tr.min,
        max: tr.max,
        unit: tr.unit,
        display: tr.published ? tr.display : null,
        basis: tr.basis,
        published: tr.published,
        claimIds: validIds,
      };
    };

    const doneStep = buildExecutedAgentDoneStep(
      resolved,
      probeOutput,
      composioResult,
      research,
      sanitizeIds([
        ...evidence.filter((e) => e.id.startsWith('probe-')).slice(0, 2).map((e) => e.id),
        ...composioIdMap.slice(0, 1),
      ])
    );

    const startIdx = doneStep ? 2 : 1;
    const llmSteps: GuideStep[] = data.steps.slice(0, 12).map((s, idx) => ({
      number: idx + startIdx,
      title: s.title,
      consoleUrl: sanitizeDeveloperConsoleUrl(s.consoleUrl, resolved.websiteUrl),
      exactInputs: s.exactInputs,
      owner: s.owner, // strictly AGENT_CAN_DO or YOU (never unbacked AGENT_DONE)
      ownerProof: null,
      doneWhen: s.doneWhen,
      targetRung: s.targetRung,
      concept: s.concept,
      notes: s.notes,
      claimIds: sanitizeIds(s.claimIds),
    }));

    const prereqs: Prerequisite[] = data.prerequisites.slice(0, 16).map((p) => ({
      ...p,
      claimIds: sanitizeIds(p.claimIds),
    }));

    const drafts: CopyDraft[] = !rubric.rated
      ? []
      : data.drafts.length > 0
        ? data.drafts.slice(0, 8).map((d) => ({
            ...d,
            status: 'DRAFT' as const,
          }))
        : buildDefaultDrafts(resolved.canonicalName, classification.authType);

    const gotchas: Gotcha[] = data.gotchas.slice(0, 10).map((g) => ({
      ...g,
      claimIds: sanitizeIds(g.claimIds),
    }));

    const managedAuthCheck = {
      ...composioResult.check,
      claimIds: composioIdMap.length > 0 ? sanitizeIds(composioIdMap) : [],
    };

    // Update final token/cost telemetry after synthesis call
    const finalStats: RunStats = {
      ...stats,
      inputTokens: tracker.inputTokens,
      outputTokens: tracker.outputTokens,
      estimatedCostUsd: tracker.totalEstimatedCostUsd(),
      modelUsed: tracker.getModelsUsed().length > 0 ? tracker.getModelsUsed().join(', ') : null,
      llmProvider: tracker.getPrimaryProvider(),
      fallbackUsed: tracker.fallbackUsed,
      searchGrounded: Boolean(research?.searchGrounded || tracker.searchGrounded),
      searchProvider: research?.searchProvider,
      tavilyCreditsUsed: research?.tavilyCreditsUsed ?? 0,
      searchCacheHits: research?.searchCacheHits ?? 0,
      partial: runState !== 'complete',
      partialReasons:
        runState !== 'complete' && !rubric.rated
          ? Array.from(new Set([...partialReasons, ...rubric.missingEvidence.map((m) => `Missing: ${m}`)]))
          : partialReasons,
    };

    const guide: Guide = {
      version: '1.0',
      slug: resolved.slug,
      appName: resolved.canonicalName,
      useCase,
      useCaseKey,
      provenance: 'agent_generated',
      reviewedBy: null,
      reviewedAt: null,
      generatedAt: now,
      verdictCard: {
        appName: resolved.canonicalName,
        slug: resolved.slug,
        canonicalUrl: safeUrl(resolved.websiteUrl),
        developerPortalUrl: portalUrl,
        authType: classification.authType,
        shortCircuited: classification.shortCircuit,
        shortCircuitReason: classification.shortCircuit ? classification.reason : null,
        runState,
        rated: rubric.rated,
        difficulty: rubric.difficulty,
        isLowerBound: rubric.isLowerBound ?? false,
        unknownGates: rubric.unknownGates ?? [],
        score: rubric.score,
        triggeredGates: rubric.triggeredGates,
        missingEvidence: rubric.missingEvidence,
        scoringRationale: rubric.rationale,
        gates,
        gateEvidence,
        ladder,
        timeModel: {
          handsOnEffort: sanitizeTimeRange(
            data.timeModel?.handsOnEffort,
            'Not published; depends on your implementation stack and scope complexity.'
          ),
          providerReviewWait: sanitizeTimeRange(
            data.timeModel?.providerReviewWait,
            'Not published in verified official documentation fetched during this run.'
          ),
          likelyCalendarTime: sanitizeTimeRange(
            data.timeModel?.likelyCalendarTime,
            'Not published; total calendar time depends on provider review queues and rework rounds.'
          ),
        },
        costs: {
          summary: data.costs?.summary ?? 'Pricing / paid-tier requirements were not confirmed in fetched docs.',
          tiers: data.costs?.tiers ?? [],
          claimIds: sanitizeIds(data.costs?.claimIds ?? []),
        },
        biggestBlocker: research?.extractionFailed
          ? `Claim extraction failed on both LLM providers (${research.extractionError ?? 'request failed'}).`
          : rubric.rated
            ? data.biggestBlocker
            : `Not rated: ${rubric.missingEvidence.join('; ') || 'insufficient verified official evidence.'}`,
        nextAction: research?.extractionFailed
          ? 'Wait briefly and click Retry Live to re-run claim extraction. This failed run was not saved as a guide.'
          : data.nextAction,
        lastChecked: now,
        summary: data.summary,
        claimIds: verdictClaimIds,
      },
      conceptClarification:
        data.conceptClarification ??
        buildDefaultConcepts(resolved.canonicalName, classification.authType, managedAuthCheck.toolkitSlug),
      managedAuthCheck,
      prerequisites: prereqs,
      steps: doneStep ? [doneStep, ...llmSteps] : llmSteps,
      drafts,
      gotchas,
      verificationLedger: {
        testedItems: [...probeOutput.probes, composioResult.probe],
        notTestedItems: [
          'Did not register a real Provider OAuth App or submit for provider review.',
          'Did not execute end-user OAuth consent or store real tokens.',
          'Did not test live rate-limit saturation or enterprise tenant admin consent.',
        ],
        openQuestions: Array.from(
          new Set([
            ...data.openQuestions,
            ...partialReasons,
          ])
        ).slice(0, 12),
        conflicts,
        uncitedFlags: [],
        stats: finalStats,
      },
      sources: buildSources(research, probeOutput, composioResult, evidence),
      evidence,
      scopeComparison: data.scopeComparison
        ? {
            ...data.scopeComparison,
            restrictedGatesDelta: Array.from(
              new Set([...data.scopeComparison.restrictedGatesDelta, ...data.restrictedGatesDelta])
            ),
          }
        : undefined,
    };

    const integrity = checkClaimIntegrity(guide);
    guide.verificationLedger.uncitedFlags = [
      ...integrity.missingClaimIds.map((m) => `missing:${m}`),
      ...integrity.uncitedSections.map((u) => `uncited:${u}`),
      ...integrity.agentDoneWithoutProof.map((n) => `agent_done_no_proof:step-${n}`),
    ];

    return GuideSchema.parse(stripLongDashesDeep(guide));
  } catch (err) {
    const reasons = [
      ...partialReasons,
      `Synthesis fallback: ${err instanceof Error ? err.message.slice(0, 160) : 'unknown error'}`,
    ];
    return buildFallbackGuide({
      resolved,
      classification,
      useCase,
      research,
      probeOutput,
      composioResult,
      evidence,
      conflicts,
      stats: {
        ...stats,
        inputTokens: tracker.inputTokens,
        outputTokens: tracker.outputTokens,
        estimatedCostUsd: tracker.totalEstimatedCostUsd(),
        modelUsed: tracker.getModelsUsed().length > 0 ? tracker.getModelsUsed().join(', ') : null,
      },
      fallbackClaimId: actualFallbackId,
      partialReasons: reasons,
    });
  }
}
