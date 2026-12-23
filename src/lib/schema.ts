import { z } from 'zod';

// ---------------------------------------------------------------------------
// 1. Core Taxonomy: 4 Distinct Concepts (kept distinct everywhere)
// ---------------------------------------------------------------------------
export const ConceptKeySchema = z.enum([
  'provider_oauth_app',
  'integration',
  'user_connection',
  'managed_oauth_app',
]);
export type ConceptKey = z.infer<typeof ConceptKeySchema>;

export const CONCEPT_DEFINITIONS: Record<
  ConceptKey,
  { label: string; shortLabel: string; definition: string }
> = {
  provider_oauth_app: {
    label: 'Provider OAuth App',
    shortLabel: 'Provider App',
    definition:
      'The client registration you create inside the provider developer portal (client ID, client secret, redirect URIs, scopes, and verification/review status).',
  },
  integration: {
    label: 'Integration',
    shortLabel: 'Integration',
    definition:
      'Your product code and configuration connecting to the provider API (authorize/token/refresh logic, webhook/callback routes, scope handling, error recovery).',
  },
  user_connection: {
    label: 'User Connection',
    shortLabel: 'User Connection',
    definition:
      'One end-user or tenant’s active authorization grant (encrypted access/refresh tokens, granted scopes, expiry, and revocation status stored server-side).',
  },
  managed_oauth_app: {
    label: 'Managed OAuth App',
    shortLabel: 'Managed App',
    definition:
      'A third-party platform’s (e.g., Composio) pre-registered/pre-verified Provider OAuth App that brokers user connections so you can skip creating or reviewing your own.',
  },
};

// ---------------------------------------------------------------------------
// 2. Readiness Ladder (4 distinct rungs, reported separately)
// ---------------------------------------------------------------------------
export const ReadinessRungIdSchema = z.enum([
  'L1_TEST',
  'L2_PILOT',
  'L3_PRODUCTION',
  'L4_SCALE',
]);
export type ReadinessRungId = z.infer<typeof ReadinessRungIdSchema>;

export const READINESS_RUNG_META: Record<
  ReadinessRungId,
  { label: string; title: string; definition: string }
> = {
  L1_TEST: {
    label: 'L1',
    title: 'Test (Your Own Account)',
    definition: 'Your own developer or test account can complete authorization and call the API.',
  },
  L2_PILOT: {
    label: 'L2',
    title: 'Pilot (Limited External Users)',
    definition: 'A bounded set of external pilot users (often allowlisted test users) can authorize.',
  },
  L3_PRODUCTION: {
    label: 'L3',
    title: 'Production (Any External User)',
    definition: 'Any external user can authorize without test-user caps, unverified warnings, or manual allowlists.',
  },
  L4_SCALE: {
    label: 'L4',
    title: 'Scale (Production Hardened)',
    definition: 'Rate limits, token lifetimes, listing rules, and enterprise admin consent do not break production.',
  },
};

// ---------------------------------------------------------------------------
// 3. Use-Case Context
// ---------------------------------------------------------------------------
export const UseCaseContextSchema = z.object({
  label: z
    .string()
    .min(1)
    .default('Public multi-tenant AI agent, server-side token storage'),
  audience: z.enum(['public', 'internal']).default('public'),
  scopeTier: z.enum(['narrow', 'restricted']).default('narrow'),
  tokenStorage: z.enum(['server_side', 'client_side']).default('server_side'),
  appType: z.enum(['ai_agent', 'saas_web', 'cli_desktop']).default('ai_agent'),
});
export type UseCaseContext = z.infer<typeof UseCaseContextSchema>;

export const DEFAULT_USE_CASE: UseCaseContext = {
  label: 'Public multi-tenant AI agent, server-side token storage',
  audience: 'public',
  scopeTier: 'narrow',
  tokenStorage: 'server_side',
  appType: 'ai_agent',
};

export function makeUseCaseKey(ctx: Partial<UseCaseContext> = {}): string {
  const audience = ctx.audience ?? DEFAULT_USE_CASE.audience;
  const scopeTier = ctx.scopeTier ?? DEFAULT_USE_CASE.scopeTier;
  const tokenStorage = ctx.tokenStorage ?? DEFAULT_USE_CASE.tokenStorage;
  const appType = ctx.appType ?? DEFAULT_USE_CASE.appType;
  return `${audience}__${scopeTier}__${tokenStorage}__${appType}`;
}

export function formatUseCaseLabel(ctx: Partial<UseCaseContext> = {}): string {
  const audience = ctx.audience ?? DEFAULT_USE_CASE.audience;
  const scopeTier = ctx.scopeTier ?? DEFAULT_USE_CASE.scopeTier;
  const storage = ctx.tokenStorage ?? DEFAULT_USE_CASE.tokenStorage;
  if (
    audience === 'public' &&
    scopeTier === 'narrow' &&
    storage === 'server_side' &&
    (ctx.appType ?? 'ai_agent') === 'ai_agent'
  ) {
    return 'Public multi-tenant AI agent, server-side token storage';
  }
  const audText = audience === 'public' ? 'Public multi-tenant' : 'Internal single-org';
  const scopeText = scopeTier === 'restricted' ? 'restricted/sensitive scopes' : 'narrow scopes';
  const storageText = storage === 'server_side' ? 'server-side token storage' : 'client-side storage';
  const typeText =
    ctx.appType === 'saas_web'
      ? 'SaaS web app'
      : ctx.appType === 'cli_desktop'
        ? 'CLI/desktop app'
        : 'AI agent';
  return `${audText} ${typeText} (${scopeText}), ${storageText}`;
}

// ---------------------------------------------------------------------------
// 4. Difficulty Rubric & Boolean Gates
// ---------------------------------------------------------------------------
export const DifficultyTierSchema = z.enum([
  'Instant',
  'Easy',
  'Moderate',
  'Hard',
  'Gated',
]);
export type DifficultyTier = z.infer<typeof DifficultyTierSchema>;

export const GateKeySchema = z.enum([
  'self_serve_signup',
  'domain_or_business_verification',
  'manual_review',
  'demo_video',
  'security_assessment',
  'partner_or_contract_gate',
  'paid_account_required',
  'enterprise_admin_consent',
  'no_public_access',
]);
export type GateKey = z.infer<typeof GateKeySchema>;

export const BooleanGatesSchema = z.object({
  self_serve_signup: z.boolean().nullable(),
  domain_or_business_verification: z.boolean().nullable(),
  manual_review: z.boolean().nullable(),
  demo_video: z.boolean().nullable(),
  security_assessment: z.boolean().nullable(),
  partner_or_contract_gate: z.boolean().nullable(),
  paid_account_required: z.boolean().nullable(),
  enterprise_admin_consent: z.boolean().nullable(),
  no_public_access: z.boolean().nullable(),
});
export type BooleanGates = z.infer<typeof BooleanGatesSchema>;

export const RunStateSchema = z.enum(['complete', 'partial', 'failed']);
export type RunState = z.infer<typeof RunStateSchema>;

export const GateEvidenceItemSchema = z.object({
  value: z.boolean().nullable(),
  status: z.enum(['confirmed', 'inferred', 'unknown']),
  claimIds: z.array(z.string()),
  note: z.string().optional(),
});
export type GateEvidenceItem = z.infer<typeof GateEvidenceItemSchema>;

export const GateEvidenceMapSchema = z.object({
  self_serve_signup: GateEvidenceItemSchema,
  domain_or_business_verification: GateEvidenceItemSchema,
  manual_review: GateEvidenceItemSchema,
  demo_video: GateEvidenceItemSchema,
  security_assessment: GateEvidenceItemSchema,
  partner_or_contract_gate: GateEvidenceItemSchema,
  paid_account_required: GateEvidenceItemSchema,
  enterprise_admin_consent: GateEvidenceItemSchema,
  no_public_access: GateEvidenceItemSchema,
});
export type GateEvidenceMap = z.infer<typeof GateEvidenceMapSchema>;

// ---------------------------------------------------------------------------
// 5. Auth Type Classification
// ---------------------------------------------------------------------------
export const AuthTypeSchema = z.enum([
  'oauth2',
  'oauth1a',
  'api_key_only',
  'no_public_api',
  'partner_only',
  'unknown',
]);
export type AuthType = z.infer<typeof AuthTypeSchema>;

// ---------------------------------------------------------------------------
// 6. Evidence Taxonomy (attached to every claim)
// ---------------------------------------------------------------------------
export const EvidenceTagSchema = z.enum([
  'TESTED',
  'OFFICIAL',
  'THIRD_PARTY',
  'INFERRED',
  'UNKNOWN',
]);
export type EvidenceTag = z.infer<typeof EvidenceTagSchema>;

export const ProbeRecordSchema = z.object({
  probeType: z.enum([
    'well_known_oauth',
    'well_known_oidc',
    'auth_endpoint',
    'token_endpoint',
    'dcr_endpoint',
    'portal_wall',
    'composio_docs',
    'api_root',
  ]),
  method: z.enum(['GET', 'HEAD', 'POST']).default('GET'),
  url: z.string(),
  requestSummary: z.string(),
  statusCode: z.number().int().nullable().default(null),
  responseSummary: z.string(),
  findings: z.record(z.string(), z.unknown()).optional(),
  latencyMs: z.number().nonnegative().nullable().optional(),
  testedAt: z.string(),
  ok: z.boolean(),
});
export type ProbeRecord = z.infer<typeof ProbeRecordSchema>;

export const EvidenceVerificationSchema = z.object({
  excerptMatched: z.boolean().optional(),
  judgeSupported: z.boolean().optional(),
  judgeNote: z.string().optional(),
  originalTag: EvidenceTagSchema.optional(),
  downgradeReason: z.string().optional(),
  verifiedAt: z.string().optional(),
});
export type EvidenceVerification = z.infer<typeof EvidenceVerificationSchema>;

export const EvidenceItemSchema = z.object({
  id: z.string().min(1),
  tag: EvidenceTagSchema,
  claim: z.string().min(1),
  excerpt: z.string().nullable().default(null),
  sourceUrl: z.string().nullable().default(null),
  sourceTitle: z.string().nullable().default(null),
  retrievedAt: z.string(),
  verification: EvidenceVerificationSchema.optional(),
  probe: ProbeRecordSchema.optional(),
  reasoning: z.string().nullable().default(null),
  howToVerify: z.string().nullable().default(null),
  conflictWith: z.array(z.string()).optional(),
});
export type EvidenceItem = z.infer<typeof EvidenceItemSchema>;

export const ConflictNoteSchema = z.object({
  id: z.string(),
  topic: z.string(),
  officialClaimId: z.string().nullable().default(null),
  thirdPartyClaimIds: z.array(z.string()),
  summary: z.string(),
  resolution: z.enum(['official_wins', 'unresolved']),
});
export type ConflictNote = z.infer<typeof ConflictNoteSchema>;

// ---------------------------------------------------------------------------
// 7. Time Model (3 separate ranges, each with basis or "not published")
// ---------------------------------------------------------------------------
export const TimeRangeSchema = z.object({
  min: z.number().nonnegative().nullable(),
  max: z.number().nonnegative().nullable(),
  unit: z.enum(['minutes', 'hours', 'days', 'weeks', 'months']).nullable(),
  display: z.string().nullable(),
  basis: z.string().min(1),
  published: z.boolean(),
  claimIds: z.array(z.string()),
});
export type TimeRange = z.infer<typeof TimeRangeSchema>;

export const TimeModelSchema = z.object({
  handsOnEffort: TimeRangeSchema,
  providerReviewWait: TimeRangeSchema,
  likelyCalendarTime: TimeRangeSchema,
});
export type TimeModel = z.infer<typeof TimeModelSchema>;

// ---------------------------------------------------------------------------
// 8. Step Ownership & Guide Sections
// ---------------------------------------------------------------------------
export const StepOwnerSchema = z.enum(['AGENT_DONE', 'AGENT_CAN_DO', 'YOU']);
export type StepOwner = z.infer<typeof StepOwnerSchema>;

export const ReadinessRungStatusSchema = z.enum([
  'ready',
  'blocked',
  'conditional',
  'not_applicable',
  'unknown',
]);
export type ReadinessRungStatus = z.infer<typeof ReadinessRungStatusSchema>;

export const ReadinessRungSchema = z.object({
  id: ReadinessRungIdSchema,
  title: z.string(),
  definition: z.string(),
  status: ReadinessRungStatusSchema.nullable(),
  difficulty: DifficultyTierSchema.nullable(),
  summary: z.string(),
  blockers: z.array(z.string()),
  prerequisites: z.array(z.string()),
  claimIds: z.array(z.string()),
});
export type ReadinessRung = z.infer<typeof ReadinessRungSchema>;

export const VerdictCardSchema = z.object({
  appName: z.string(),
  slug: z.string(),
  canonicalUrl: z.string().nullable().default(null),
  developerPortalUrl: z.string().nullable().default(null),
  authType: AuthTypeSchema,
  shortCircuited: z.boolean().default(false),
  shortCircuitReason: z.string().nullable().default(null),
  runState: RunStateSchema.optional(),
  rated: z.boolean().optional(),
  difficulty: DifficultyTierSchema.nullable(),
  isLowerBound: z.boolean().default(false).optional(),
  unknownGates: z.array(GateKeySchema).default([]).optional(),
  score: z.number().nonnegative().nullable().default(null),
  missingEvidence: z.array(z.string()).default([]),
  triggeredGates: z.array(GateKeySchema),
  scoringRationale: z.array(z.string()),
  gates: BooleanGatesSchema,
  gateEvidence: GateEvidenceMapSchema,
  ladder: z.array(ReadinessRungSchema).length(4),
  timeModel: TimeModelSchema,
  costs: z.object({
    summary: z.string(),
    tiers: z.array(z.string()),
    claimIds: z.array(z.string()),
  }),
  biggestBlocker: z.string(),
  nextAction: z.string(),
  lastChecked: z.string(),
  summary: z.string(),
  claimIds: z.array(z.string()),
});
export type VerdictCard = z.infer<typeof VerdictCardSchema>;

export const ConceptClarificationSchema = z.object({
  provider_oauth_app: z.string(),
  integration: z.string(),
  user_connection: z.string(),
  managed_oauth_app: z.string(),
});
export type ConceptClarification = z.infer<typeof ConceptClarificationSchema>;

export const ManagedAuthCheckSchema = z.object({
  provider: z.literal('composio'),
  status: z.enum(['available', 'available_with_limits', 'not_available', 'unknown']),
  docsUrl: z.string(),
  toolkitSlug: z.string().nullable().default(null),
  managedAuthNote: z.string(),
  pros: z.array(z.string()),
  cons: z.array(z.string()),
  tradeoffs: z.array(z.string()),
  claimIds: z.array(z.string()),
  checkedAt: z.string(),
});
export type ManagedAuthCheck = z.infer<typeof ManagedAuthCheckSchema>;

export const PrerequisiteSchema = z.object({
  id: z.string(),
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
  title: z.string(),
  requiredForRung: ReadinessRungIdSchema,
  status: z.enum(['required', 'recommended', 'conditional', 'unknown']),
  detail: z.string(),
  owner: StepOwnerSchema,
  claimIds: z.array(z.string()),
});
export type Prerequisite = z.infer<typeof PrerequisiteSchema>;

export const GuideStepInputSchema = z.object({
  key: z.string(),
  value: z.string(),
  isPlaceholder: z.boolean().default(false),
});

export const GuideStepSchema = z
  .object({
    number: z.number().int().positive(),
    title: z.string(),
    consoleUrl: z.string().nullable().default(null),
    exactInputs: z.array(GuideStepInputSchema).default([]),
    owner: StepOwnerSchema,
    ownerProof: z.string().nullable().default(null),
    doneWhen: z.string(),
    targetRung: ReadinessRungIdSchema,
    concept: ConceptKeySchema,
    notes: z.string().nullable().default(null),
    claimIds: z.array(z.string()),
  })
  .refine(
    (s) => s.owner !== 'AGENT_DONE' || (typeof s.ownerProof === 'string' && s.ownerProof.trim().length > 0),
    {
      message: 'Steps marked AGENT_DONE must include execution log proof in ownerProof.',
      path: ['ownerProof'],
    }
  );
export type GuideStep = z.infer<typeof GuideStepSchema>;

export const CopyDraftSchema = z.object({
  id: z.string(),
  title: z.string(),
  kind: z.enum([
    'redirect_uri',
    'scope_justification',
    'privacy_clause',
    'reviewer_instructions',
    'other',
  ]),
  status: z.literal('DRAFT').default('DRAFT'),
  placeholders: z.array(z.string()),
  content: z.string(),
  note: z.string().nullable().default(null),
});
export type CopyDraft = z.infer<typeof CopyDraftSchema>;

export const GotchaSchema = z.object({
  id: z.string(),
  symptom: z.string(),
  workaround: z.string(),
  escalationPath: z.string(),
  severity: z.enum(['low', 'medium', 'high', 'blocker']),
  claimIds: z.array(z.string()),
});
export type Gotcha = z.infer<typeof GotchaSchema>;

export const RunStatsSchema = z.object({
  pagesRead: z.number().int().nonnegative().default(0),
  pagesBlocked: z.number().int().nonnegative().default(0),
  claimsExtracted: z.number().int().nonnegative().default(0),
  excerptsVerified: z.number().int().nonnegative().default(0),
  excerptsFailed: z.number().int().nonnegative().default(0),
  judgeSupported: z.number().int().nonnegative().default(0),
  judgeDowngraded: z.number().int().nonnegative().default(0),
  judgeRejected: z.number().int().nonnegative().default(0),
  judgeSkipped: z.number().int().nonnegative().default(0),
  dropped: z.number().int().nonnegative().default(0),
  nonExcerptItems: z.number().int().nonnegative().default(0),
  probesRun: z.number().int().nonnegative().default(0),
  probeErrors: z.number().int().nonnegative().default(0),
  durationMs: z.number().nonnegative().nullable().default(null),
  isStaticSnapshot: z.boolean().default(false),
  inputTokens: z.number().int().nonnegative().default(0),
  outputTokens: z.number().int().nonnegative().default(0),
  estimatedCostUsd: z.number().nonnegative().nullable().default(null),
  modelUsed: z.string().nullable().default(null),
  llmProvider: z.enum(['gemini', 'groq', 'none']).optional(),
  fallbackUsed: z.boolean().optional(),
  searchGrounded: z.boolean().optional(),
  searchProvider: z.string().optional(),
  tavilyCreditsUsed: z.number().nonnegative().optional(),
  searchCacheHits: z.number().int().nonnegative().optional(),
  partial: z.boolean().default(false),
  partialReasons: z.array(z.string()).default([]),
});
export type RunStats = z.infer<typeof RunStatsSchema>;

export const VerificationLedgerSchema = z.object({
  testedItems: z.array(ProbeRecordSchema),
  notTestedItems: z.array(z.string()),
  openQuestions: z.array(z.string()),
  conflicts: z.array(ConflictNoteSchema),
  uncitedFlags: z.array(z.string()).default([]),
  stats: RunStatsSchema,
});
export type VerificationLedger = z.infer<typeof VerificationLedgerSchema>;

export const GuideSourceSchema = z.object({
  url: z.string(),
  title: z.string(),
  type: z.enum(['official', 'third_party', 'probe', 'composio']),
  retrievedAt: z.string(),
  excerptCount: z.number().int().nonnegative().default(0),
  blockedReason: z.string().nullable().default(null),
});
export type GuideSource = z.infer<typeof GuideSourceSchema>;

// ---------------------------------------------------------------------------
// 9. Full OAuth Readiness Guide Schema
// ---------------------------------------------------------------------------
export const GuideProvenanceSchema = z.enum([
  'human_verified',
  'agent_generated',
  'not_yet_investigated',
]);
export type GuideProvenance = z.infer<typeof GuideProvenanceSchema>;

export const GuideSchema = z.object({
  version: z.literal('1.0').default('1.0'),
  slug: z.string().min(1),
  appName: z.string().min(1),
  useCase: UseCaseContextSchema,
  useCaseKey: z.string().min(1),
  provenance: GuideProvenanceSchema.default('agent_generated'),
  reviewedBy: z.string().nullable().default(null),
  reviewedAt: z.string().nullable().default(null),
  generatedAt: z.string(),
  verdictCard: VerdictCardSchema,
  conceptClarification: ConceptClarificationSchema,
  managedAuthCheck: ManagedAuthCheckSchema,
  prerequisites: z.array(PrerequisiteSchema),
  steps: z.array(GuideStepSchema),
  drafts: z.array(CopyDraftSchema),
  gotchas: z.array(GotchaSchema),
  verificationLedger: VerificationLedgerSchema,
  sources: z.array(GuideSourceSchema),
  evidence: z.array(EvidenceItemSchema),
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
export type Guide = z.infer<typeof GuideSchema>;

// ---------------------------------------------------------------------------
// 10. Seed App Schema (data/seed-apps.json)
// ---------------------------------------------------------------------------
export const SeedAppSchema = z.object({
  slug: z.string().min(1),
  name: z.string().min(1),
  category: z.string().min(1),
  website: z.string().url(),
  docsHint: z.string().url().optional(),
  tier: z.enum(['demo', 'library']).default('library'),
  status: GuideProvenanceSchema.default('not_yet_investigated'),
  shortNote: z.string().optional(),
});
export type SeedApp = z.infer<typeof SeedAppSchema>;

// ---------------------------------------------------------------------------
// 11. Resolve & Classify Intermediate Contracts
// ---------------------------------------------------------------------------
export const AmbiguityCandidateSchema = z.object({
  name: z.string(),
  slug: z.string(),
  officialDomain: z.string(),
  description: z.string(),
  apiDocsUrl: z.string().nullable().default(null),
});
export type AmbiguityCandidate = z.infer<typeof AmbiguityCandidateSchema>;

export const ResolveResultSchema = z.object({
  query: z.string(),
  canonicalName: z.string(),
  slug: z.string(),
  officialDomains: z.array(z.string()),
  websiteUrl: z.string().nullable(),
  developerPortalUrl: z.string().nullable(),
  apiDocsUrls: z.array(z.string()),
  ambiguous: z.boolean().default(false),
  candidates: z.array(AmbiguityCandidateSchema).default([]),
  confidence: z.enum(['high', 'medium', 'low']).default('medium'),
  note: z.string().nullable().default(null),
});
export type ResolveResult = z.infer<typeof ResolveResultSchema>;

export const ClassifyResultSchema = z.object({
  authType: AuthTypeSchema,
  supportsOAuth2: z.boolean(),
  supportsOAuth1a: z.boolean(),
  supportsApiKey: z.boolean(),
  shortCircuit: z.boolean(),
  reason: z.string(),
  evidence: z.array(EvidenceItemSchema).default([]),
});
export type ClassifyResult = z.infer<typeof ClassifyResultSchema>;

// ---------------------------------------------------------------------------
// 12. SSE Streaming Event Contracts
// ---------------------------------------------------------------------------
export const PipelineStageSchema = z.enum([
  'resolve',
  'classify',
  'research',
  'verify',
  'probe',
  'synthesize',
  'publish',
]);
export type PipelineStage = z.infer<typeof PipelineStageSchema>;

export const GenerateRequestSchema = z.object({
  query: z.string().trim().min(1).max(200),
  slug: z.string().trim().max(120).optional(),
  useCase: UseCaseContextSchema.partial().optional(),
  refresh: z.boolean().optional().default(false),
  selectedCandidate: AmbiguityCandidateSchema.optional(),
});
export type GenerateRequest = z.infer<typeof GenerateRequestSchema>;

export const SSEEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('stage_start'),
    stage: PipelineStageSchema,
    message: z.string(),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('stage_progress'),
    stage: PipelineStageSchema,
    message: z.string(),
    counts: z.record(z.string(), z.number()).optional(),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('ambiguity'),
    candidates: z.array(AmbiguityCandidateSchema),
    message: z.string(),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('partial_verdict'),
    slug: z.string(),
    appName: z.string(),
    authType: AuthTypeSchema,
    managedAuthStatus: z.enum(['available', 'available_with_limits', 'not_available', 'unknown']),
    managedAuthSlug: z.string().nullable().default(null),
    shortCircuited: z.boolean().default(false),
    note: z.string(),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('source_fetched'),
    url: z.string(),
    title: z.string(),
    sourceType: z.enum(['official', 'third_party', 'composio']),
    ok: z.boolean(),
    note: z.string().optional(),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('claim_verified'),
    verified: z.number().int().nonnegative(),
    downgraded: z.number().int().nonnegative(),
    dropped: z.number().int().nonnegative(),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('probe_result'),
    probe: ProbeRecordSchema,
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('guide_ready'),
    slug: z.string(),
    useCaseKey: z.string(),
    cached: z.boolean().default(false),
    guide: GuideSchema,
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('error'),
    stage: PipelineStageSchema.optional(),
    message: z.string(),
    recoverable: z.boolean().default(false),
    timestamp: z.string(),
  }),
  z.object({
    type: z.literal('done'),
    slug: z.string().nullable(),
    durationMs: z.number().nonnegative(),
    cached: z.boolean().default(false),
    timestamp: z.string(),
  }),
]);
export type SSEEvent = z.infer<typeof SSEEventSchema>;

export function slugifyApp(input: string): string {
  const cleaned = input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .replace(/\/.*$/, '')
    .replace(/\.[a-z]{2,10}$/, (match) => {
      // strip common TLDs only when input looks like a domain
      return input.includes('.') && !input.includes(' ') ? '' : match;
    })
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'unknown-app';
}
