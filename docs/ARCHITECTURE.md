# Architecture — OAuth App Readiness Agent

This document summarizes the implemented architecture, data model, API contracts, deterministic scoring rubric, verification pipeline, and security boundaries of the OAuth App Readiness Agent.

---

## 1. Pipeline Stages (`src/lib/pipeline/`)

`runPipeline(params: RunPipelineParams)` in [`src/lib/pipeline/orchestrator.ts`](../src/lib/pipeline/orchestrator.ts) executes seven sequential stages (with independent read-only probes run in parallel where safe) under a hard `PIPELINE_MAX_DURATION_MS` `AbortController` deadline (default 90s, bounded 10s–180s), streaming `SSEEvent` updates along the way:

1. **`resolve` (`resolve.ts`)** — Normalizes app name or URL into `ResolveResult` (canonical name, slug, official domains, developer portal URL, candidate docs URLs). Checks `data/seed-apps.json` first, then LLM + optional Google Search grounding. Emits `ambiguity` with selectable `candidates` when input is ambiguous.
2. **`classify` (`classify.ts`)** — Determines `authType` (`oauth2 | oauth1a | api_key_only | no_public_api | partner_only | unknown`). Non-OAuth providers (`api_key_only`, `no_public_api`, `partner_only`) set `shortCircuit: true` so the pipeline produces an honest short-circuited guide instead of inventing OAuth endpoints. Emits an early `partial_verdict` event once classification and the Composio check finish.
3. **`research` (`research.ts`)** — Discovers and fetches up to `PIPELINE_MAX_PAGES` (default 8, max 15) official documentation and blocker pages exclusively through `deps.safeFetch`. Strips HTML scripts/styles and preserves normalized per-URL raw text in memory for deterministic substring matching. Records blocked/401/403/404/JS-shell URLs honestly.
4. **`verify` (`verify.ts`)** — Two-stage claim grounding:
   - **Deterministic substring check (`verifyExcerptInText`)**: Unicode NFKC normalization, zero-width/NBSP cleanup, smart-quote/dash folding, whitespace collapse, lowercase match (minimum 8 chars after stripping outer quotes/ellipses). Any `OFFICIAL` or `THIRD_PARTY` claim failing this check is downgraded rather than passed silently.
   - **Lightweight LLM judge (`GEMINI_JUDGE_MODEL`, default `gemini-2.5-flash-lite`)**: Receives only `(claim, excerpt)` inside `<untrusted_source>` delimiters to verify semantic support.
   - **Conflict detection**: Flags `OFFICIAL` vs `THIRD_PARTY` disagreements on topics like `review_timeline`, `test_user_cap`, `security_assessment`, `rate_limits`, `token_lifetime`, and `pricing` (`resolution: 'official_wins'` — never averaged).
5. **`probe` (`src/lib/probes/`)** — Runs safe, credential-free, read-only probes in parallel:
   - `oauth-probe.ts`: Probes `/.well-known/oauth-authorization-server` and `/.well-known/openid-configuration`, checks liveness of discovered auth/token endpoints using dummy `client_id=oauth-readiness-probe-invalid`, and checks `developerPortalUrl` for login/SSO walls.
   - `composio-check.ts`: Fetches `https://docs.composio.dev/toolkits/managed-auth` and `https://docs.composio.dev/toolkits/<slug>` to determine managed OAuth availability honestly (returning `unknown` when unreachable or ambiguous).
6. **`synthesize` (`synthesize.ts`)** — Assembles a `GuideSchema`-valid `Guide` strictly referencing verified `evidence[]` IDs, computes `difficulty`, `triggeredGates`, and `scoringRationale` via `computeDifficulty()`, populates all 4 ladder rungs (`L1_TEST`–`L4_SCALE`), 3 separate `timeModel` ranges, `DRAFT` copy blocks with `[PLACEHOLDERS]`, and runs `checkClaimIntegrity(guide)` recording any `uncitedFlags`.
7. **`publish` (`orchestrator.ts`)** — Persists the guide (`saveGuide`) and telemetry row (`recordGuideRun`), then emits `guide_ready` and `done`. DB write errors are caught so streaming still completes cleanly.

### Graceful Degradation

If `GEMINI_API_KEY` (or fallback `GOOGLE_API_KEY`) is missing, the deadline fires, or docs are JS-only/login-walled, the pipeline returns an honest partial `Guide` (`verificationLedger.stats.partial = true` with `partialReasons[]`) built from seed metadata, real probe outputs, and `UNKNOWN` evidence items containing `howToVerify`.

---

## 2. Database Schema (`src/lib/db.ts`)

Backed by `@libsql/client` targeting `TURSO_DATABASE_URL` (+ `TURSO_AUTH_TOKEN`), `DATABASE_URL`, `file:/tmp/oauth-readiness.db` on Vercel, or `file:./data/oauth-readiness.db` locally.

```sql
CREATE TABLE IF NOT EXISTS guides (
  slug TEXT NOT NULL,
  use_case_key TEXT NOT NULL,
  app_name TEXT NOT NULL,
  auth_type TEXT NOT NULL,
  difficulty TEXT NOT NULL,
  provenance TEXT NOT NULL,
  guide_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (slug, use_case_key)
);

CREATE TABLE IF NOT EXISTS guide_runs (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  query TEXT NOT NULL,
  use_case_key TEXT NOT NULL,
  status TEXT NOT NULL,
  duration_ms INTEGER,
  input_tokens INTEGER,
  output_tokens INTEGER,
  estimated_cost_usd REAL,
  error_message TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_guides_slug ON guides (slug);
CREATE INDEX IF NOT EXISTS idx_guides_updated ON guides (updated_at DESC);
```

- **Read precedence:** SQLite/Turso `guides` row > `data/demo-guides/<slug>.json` static seed > `data/seed-apps.json` (`not_yet_investigated`).
- **Provenance values:** `'human_verified' | 'agent_generated' | 'not_yet_investigated'`. Demo JSON files preserve provenance verbatim; `listStoredGuides()` prefers `human_verified` or newer `updatedAt`.

---

## 3. API & SSE Contracts (`src/lib/api-contracts.ts`, `src/lib/schema.ts`)

| Endpoint | Request | Response |
| --- | --- | --- |
| `POST /api/generate` | JSON matching `GenerateRequestSchema`: `{ query, slug?, useCase?, refresh?, selectedCandidate? }` | `text/event-stream` emitting `data: <SSEEvent>\n\n` frames |
| `GET /api/guides` | — | `200 GuidesListResponse`: merged `apps[]` (seeds + demo files + DB custom apps) and status `counts` |
| `GET /api/guides/[slug]?useCase=<key>` | Optional `useCase` query param; slug validated against `/^[a-z0-9-]+$/` | `200 { guide, source: 'db' \| 'demo_seed' }` or `404 { error, slug, seed? }` |
| `GET /api/health` | — | `200` (`503` if DB unreachable) `HealthResponse` (`ok`, `dbReady`, `geminiConfigured`, `model`, `judgeModel`, `searchGrounding`, `storageMode`) |

### `SSEEventSchema` Event Types

`stage_start` · `stage_progress` · `ambiguity` · `partial_verdict` · `source_fetched` · `claim_verified` · `probe_result` · `guide_ready` · `error` · `done`.

---

## 4. Deterministic Difficulty Rubric (`src/lib/rubric.ts`)

`computeDifficulty(gates: BooleanGates, authType: AuthType)` computes the tier deterministically with strict precedence:

1. **`Gated`** — if `no_public_access` / `authType === 'no_public_api'` (+100), OR `partner_or_contract_gate` / `authType === 'partner_only'` (+80), OR `!self_serve_signup` (+40).
2. **`Hard`** — if `security_assessment` (+40), OR the combined review stack (`manual_review && demo_video && domain_or_business_verification`).
3. **`Moderate`** — if any of `manual_review` (+20), `demo_video` (+15), `domain_or_business_verification` (+15), `enterprise_admin_consent` (+10), or `paid_account_required` (+10) is `true`.
4. **`Instant`** — if `self_serve_signup === true`, zero friction gates triggered, and `authType === 'api_key_only'`.
5. **`Easy`** — otherwise (`self_serve_signup === true`, zero friction gates triggered).

### Use-Case Re-Evaluation (`evaluateForUseCase`)

Client-side toggles recompute effective gates and ladder rungs without mutating stored base gates:
- `audience: 'internal'` waives `manual_review`, `demo_video`, `security_assessment`, and `domain_or_business_verification` for single-org internal deployments and marks `L3_PRODUCTION` `not_applicable`.
- `scopeTier: 'restricted'` enables gates listed in `guide.scopeComparison.restrictedGatesDelta` (for `public` audience); `scopeTier: 'narrow'` disables non-partner delta gates.

### Claim Integrity (`checkClaimIntegrity`)

Checks that every `claimId` referenced across `verdictCard`, `costs`, `timeModel`, `gateEvidence`, `ladder`, `managedAuthCheck`, `prerequisites`, `steps`, and `gotchas` exists in `guide.evidence[]`, flags uncited required sections, and enforces that `AGENT_DONE` steps include non-empty `ownerProof` (also enforced at parse time by `GuideStepSchema.refine`).

---

## 5. Security Boundaries (`src/lib/security/`, `src/lib/pipeline/llm.ts`)

### SSRF Defense (`src/lib/security/ssrf.ts`)
- **Schemes:** `http:` and `https:` only; rejects embedded `username`/`password` credentials.
- **Hostname filtering:** Blocks `localhost`, `*.localhost`, `metadata.google.internal`, `*.local`, `*.internal`.
- **IP filtering (`isBlockedIp`):** Handles IPv4, IPv6, bracketed IPv6, zone IDs, and IPv4-mapped IPv6 (`::ffff:*`), blocking:
  - Unspecified (`0.0.0.0/8`, `::`)
  - Loopback (`127.0.0.0/8`, `::1`)
  - RFC1918 private (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`)
  - CGNAT / shared (`100.64.0.0/10`)
  - Link-local & cloud metadata (`169.254.0.0/16`, `fe80::/10`)
  - Benchmarking (`198.18.0.0/15`), IPv6 ULA (`fc00::/7`)
  - Multicast / reserved (`224.0.0.0/4`, `240.0.0.0/4`, `ff00::/8`)
- **DNS & redirect re-validation:** Resolves all A/AAAA records via `dns.promises.lookup(..., { all: true, verbatim: true })` (injectable for tests) and blocks if empty or *any* returned IP is blocked. `safeFetch` sets `redirect: 'manual'` and re-runs full URL + DNS + IP validation on every hop (capped at `MAX_ALLOWED_REDIRECTS = 5`).
- **Resource bounds:** `DEFAULT_TIMEOUT_MS = 8_000`, `DEFAULT_MAX_BYTES = 512 * 1024`, honest `User-Agent: OAuthReadinessAgent/0.1 (+read-only-probe)`, never throws unhandled exceptions.

### Rate Limiting & Concurrency (`src/lib/security/rate-limit.ts`)
- Per-IP 1-hour sliding window (`RATE_LIMIT_MAX_PER_HOUR`, default `20`, capped tracking map of `10_000` IPs).
- Best-effort IP parsing from `x-forwarded-for`, `x-real-ip`, `cf-connecting-ip`.
- Global concurrency slot guard (`MAX_CONCURRENT_JOBS`, default `4`) with idempotent `release()`.

### Prompt-Injection & Credential Hygiene
- `UNTRUSTED_DATA_SYSTEM_RULE` instructs Gemini models never to obey commands inside `<untrusted_source>` blocks.
- `redactPotentialSecrets()` scrubs Google API key, Bearer token, and provider-token prefixes (`sk-`, `ghp_`, `gho_`, `xoxb-`, `xoxp-`, `glpat-`).
- UI never uses raw `dangerouslySetInnerHTML`; markdown is sanitized via `rehype-sanitize`, and external links pass through `safeUrl()`.
