# Phase 1 Audit: OAuth App Readiness Agent

**Audit date:** 2026-12-22
**Scope:** Read-only code, database, and live-behavior audit of `c:\Users\Ragu\Downloads\assignment` (commit `76bc34a`, branch `main`). No source files, data files, or Supabase rows were modified during this audit.
**Core principle:** No verdict without evidence. `"Not rated"` is valid output; a confident wrong rating is the worst failure.

---

## 1. Repository Health Checks (Real Command Output)

| Check | Command | Exit | Result |
| --- | --- | --- | --- |
| Install tree | `npm ls --depth=0` | `0` | Dependencies resolved; 3 extraneous packages reported: `@emnapi/runtime@1.11.3`, `@img/sharp-wasm32@0.35.6`, `tslib@2.9.1`. Unused `@libsql/client@0.18.0` remains in `package.json:16` and `next.config.ts:4`. |
| Typecheck | `npm run typecheck` (`tsc --noEmit`) | `0` | 0 TypeScript errors. |
| Lint | `npm run lint` | `1` | **Missing script:** `package.json:5-13` defines no `lint` script (`dev`, `build`, `start`, `typecheck`, `test`, `test:watch`, `batch:guides` only). |
| Unit tests | `npm test` (`vitest run`) | `0` | 7 test files, 53 passed (53), duration 1.56s (Vitest warns ESM syntax in CommonJS-loaded `vitest.config.ts:1:1`). |
| Production build | `npm run build` (`next build`, Next.js `16.5.3` Turbopack) | `0` | Compiled in 1629ms, TS finished in 4.2s, 11 routes emitted (1 static `/_not-found`, 10 dynamic). Warning: ignored parent `C:\Users\Ragu\package-lock.json`. |

Note: `task-1009` (`npm run start -- -p 3000`) was stopped before running `npm run build`.

---

## 2. Database & Seed Snapshot (Read-Only Query, 2026-12-22)

Live Supabase `guides` table contains **101 rows** (100 from `data/seed-apps.json` plus 1 custom run `dub`).

| Metric | Count / 101 | Notes |
| --- | --- | --- |
| DB `label = 'human_reviewed'` | `5` | `gmail`, `slack`, `github`, `linkedin`, `postmark`. No `reviewer` or `reviewed_at` columns exist in `supabase/migrations/001_init.sql:7-17`. |
| DB `label = 'agent_generated'` | `96` | 95 seed library apps + custom `dub`. |
| `authType` breakdown | `oauth2: 70`, `api_key_only: 20`, `unknown: 10`, `no_public_api: 1` | 10 `unknown`-auth apps all still carry a difficulty rating. |
| `difficulty` breakdown | `Easy: 60`, `Instant: 20`, `Gated: 11`, `Hard: 5`, `Moderate: 5` | **0** unrated rows exist because schema/rubric have no `"Not rated"` state. |
| `searchGrounded === true` | **`0`** | `ungroundedCount: 96`; 5 demo seed files omit the field. |
| `fallbackUsed === true` | `30` | Provider counts: `gemini: 90`, `none: 9`, `groq: 2`. |
| `partial === true` | **`23`** | All 23 hit `Synthesis fallback` (14 hit HTTP `429`). |
| `pagesRead === 0` | **`58`** | **All 58** still received a difficulty rating and an `AGENT_DONE` step 1. |
| `claimsExtracted === 0` | **`69`** | Over two-thirds of stored guides have zero extracted doc claims. |
| `judgeSupported === 0` | **`80`** | Includes all 5 demo guides; `8` guides have `excerptsVerified > 0` with `judgeSupported === 0`. |
| `difficulty === 'Easy'` with `pagesRead === 0` | **`39`** | Out of 60 `Easy` guides (`score = 0`). |
| `developerPortalUrl` or `steps[1].consoleUrl` equals consumer homepage | **`29`** | Includes `instagram.com/`, `quickbooks.intuit.com/`, `zoom.us/`, `dub.co/`, `posthog.com/`. |
| `managedAuthCheck.status` | `available: 89`, `available_with_limits: 8`, `unknown: 2`, `not_available: 2` | 97/101 claim Composio managed auth is available via Markdown scraping (see P0-4). |
| `durationMs === 0` | `5` | All 5 demo guides (`gmail`, `slack`, `github`, `linkedin`, `postmark`). |
| `seedsWithoutDocsHint` | `95 / 100` | Only the 5 demo entries in `data/seed-apps.json:2-6` have `docsHint`. |
| `ladderInconsistent` (`L3=blocked && L4=ready`) | `0` | Fixed earlier by `enforceLadderInvariant()` (`src/lib/rubric.ts:132-151`). |
| `missingClaimRefCount` (`uncitedFlags.length > 0`) | `0` | Passes only because `sanitizeIds()` pads missing refs with `ev-unknown-unconfirmed` (`src/lib/pipeline/synthesize.ts:1083-1087`). |

---

## 3. Pipeline Map (End to End)

| Stage | File | Inputs | Outputs | Behavior on Failure / Empty Result |
| --- | --- | --- | --- | --- |
| 1. Input | `src/app/api/jobs/route.ts:44-169`, `src/app/api/generate/route.ts:41-244` | `GenerateRequestSchema` (`query`, `slug?`, `useCase?`, `refresh?`, `selectedCandidate?`) | Job row + SSE stream | `/api/jobs` checks per-IP limit, concurrency slot, and daily cap (fails open on DB error at `src/lib/db.ts:229-231`); `/api/generate` skips `reserveDailyLiveRun()`. Cache hit returns stored guide without checking `partial` or failure status. |
| 2. Resolve | `src/lib/pipeline/resolve.ts:191-349` | `query`, `slug?`, `selectedCandidate?` | `ResolveResult` (`canonicalName`, `slug`, `officialDomains`, `websiteUrl`, `developerPortalUrl`, `apiDocsUrls`, `ambiguous`, `candidates`) | Matches `data/seed-apps.json` first (no LLM call). For 95 library seeds lacking `docsHint`, `developerPortalUrl = null` and `apiDocsUrls = []`. On LLM failure, falls back to URL normalization or bare `query` with `officialDomains: []`. |
| 3. Source discovery | `src/lib/pipeline/research.ts:215-286` | `ResolveResult`, `UseCaseContext` | Ordered candidate URLs (`maxPages`) | Calls Gemini Search grounding ONLY if `isSearchGroundingEnabled()` is true (`research.ts:231`). Currently `GEMINI_USE_SEARCH_GROUNDING=false` in `.env.local` and `.env.example:10`, so discovery is **disabled**. Falls back to `resolved.websiteUrl` (consumer homepage, `research.ts:278-280`). Discovery errors are swallowed (`research.ts:272-274`). |
| 4. Classify | `src/lib/pipeline/classify.ts:52-265` | `ResolveResult`, `safeFetch` | `ClassifyResult` (`authType`, `shortCircuit`, `reason`, `evidence`) | Fetches up to 2 seed URLs (none for 95 library apps without `docsHint`). Calls LLM with `useSearchGrounding: fetchedSnippets.length === 0 && isSearchGroundingEnabled()` (false). On error, returns `authType: 'unknown'`, `shortCircuit: false` (`classify.ts:242-264`). Overridden to `oauth2` if `probeOAuth` finds auth+token endpoints (`orchestrator.ts:193-206`). |
| 5. Fetch | `src/lib/pipeline/research.ts:293-438`, `src/lib/security/ssrf.ts:389-630` | Candidate URLs | `pages[]`, `blockedPages[]`, `pageTextMap` | SSRF-hardened (`http/https` only, DNS check, redirect re-validation, max 5 hops, 512KB cap, 8s timeout). Detects 401/403/404/429/5xx, login redirects, CAPTCHA, and JS shells (`research.ts:80-137`). Failures go to `blockedPages[]`; pipeline continues with 0 readable pages without marking `partial`. |
| 6. Extract | `src/lib/pipeline/research.ts:449-520` | `pages[]` wrapped in `<untrusted_web_content>` | `rawClaims[]`, `discoveredDeveloperPortalUrl` | Skipped silently if `pages.length === 0`. LLM errors swallowed (`research.ts:517-519`), returning `rawClaims: []` without adding to `partialReasons`. |
| 7. Verify (substring) | `src/lib/pipeline/verify.ts:212-312` | `rawClaims[]`, `pageTextMap` | `staged[]`, `VerifyStats` | Deterministic normalized substring check (`verifyExcerptInText`, min 8 chars). Failures downgraded to `INFERRED` (if page exists) or `UNKNOWN` (if missing). Duplicates and `<8`-char claims incremented in `stats.dropped`, which is **omitted from `RunStatsSchema`** (`src/lib/schema.ts:446-466`). |
| 8. Judge | `src/lib/pipeline/verify.ts:314-405` | Excerpt-matched `OFFICIAL`/`THIRD_PARTY` items | `judgeSupported`, `judgeDowngraded`, updated tags | Sends `(claim, excerpt)` batches of 16 to `getJudgeModel()`. If call fails or times out, `catch` (`verify.ts:395-403`) keeps original `OFFICIAL`/`THIRD_PARTY` tag and records `judgeNote: "Judge check skipped..."` without downgrading or marking `partial`. |
| 9. Probe | `src/lib/probes/oauth-probe.ts:199-608`, `src/lib/probes/composio-check.ts:116-330` | `ResolveResult`, `canonicalName`, `slug` | `OAuthProbeOutput`, `ComposioCheckResult` | Runs in parallel with Classify (`orchestrator.ts:154-166`). Probes `/.well-known/oauth-authorization-server` and `/.well-known/openid-configuration` on `officialDomains`, dummy `client_id` auth/token endpoints, and `developerPortalUrl`. Composio check scrapes docs (not API) and returns `available` on text match (see P0-4). Rejections fall back to `emptyProbeOutput()` / `emptyComposioResult()`. |
| 10. Score | `src/lib/rubric.ts:36-279` | `BooleanGates`, `authType`, `ladder` | `RubricResult` (`difficulty`, `triggeredGates`, `rationale`, `score`) | **No `"Not rated"` state.** Score starts at `0`; `!self_serve_signup` adds `40` and returns `Gated`; fall-through returns `Easy` (score `0`) unconditionally. `enforceLadderInvariant()` prevents `L3=blocked && L4=ready`. `evaluateForUseCase()` silently waives 4 gates for `internal` audience. |
| 11. Synthesize | `src/lib/pipeline/synthesize.ts:866-1346` | `resolved`, `classification`, `research`, `verified`, `probeOutput`, `composioResult` | Zod-validated `Guide` | Calls `generateJson` (`src/lib/pipeline/llm.ts:630-707`), which has **no retries/backoff** on Groq and **no `Retry-After`**. On any error (429, timeout, invalid JSON), `buildFallbackGuide()` (`synthesize.ts:635-864`) invents `gates.self_serve_signup = (authType === 'oauth2')`, computes `Easy` or `Gated`, emits generic drafts, `AGENT_DONE` step 1, and consumer homepage `consoleUrl`. |
| 12. Store & Render | `src/lib/db.ts:251-326`, `src/app/page.tsx:7-95`, `src/components/{HomeDirectory,GuideDetailView,VerificationLedgerSection}.tsx` | `Guide` | Supabase `guides` row (`onConflict: 'slug'`) + UI | `saveGuide()` blindly overwrites any existing good guide on refresh (single row per `slug`, ignoring `use_case`). `listStoredGuides()` drops `partial`/`pagesRead`/`claimsExtracted`. `HomeDirectory` treats all stored rows as `"Ready Guides"`. |

---

## 4. Every Place a Failure, Empty Result, or Default Turns Into a Finding

| File & Line | Mechanism | Looks Like |
| --- | --- | --- |
| `src/lib/rubric.ts:57-66, 85-88` | `defaultFalseGates()` leaves `self_serve_signup = false`; `computeDifficulty()` adds `40` and returns `'Gated'`. | `Gated (score 40)` on HTTP 429 / 0 pages read (e.g., QuickBooks, PostHog, Snowflake, Miro, Intercom). |
| `src/lib/rubric.ts:123-124` | Fall-through when `self_serve_signup = true` and all other gates are `false` returns `'Easy'` with `score = 0` regardless of evidence count. | `Easy (score 0)` with 0 pages, 0 claims, failed synthesis, or `authType = 'unknown'` (e.g., Instagram, Plaid, 39/60 Easy apps). |
| `src/lib/pipeline/synthesize.ts:708` | `buildFallbackGuide()` sets `gates.self_serve_signup = authType === 'oauth2'`. | Failed OAuth2 synthesis defaults to `Easy (score 0)` instead of unrated. |
| `src/lib/pipeline/synthesize.ts:1108-1110` | Even during normal synthesis, if LLM returns `self_serve_signup.value === null`, code falls back to `classification.authType === 'oauth2' || 'api_key_only'`. | Unverified self-serve status silently treated as `true`. |
| `src/lib/pipeline/synthesize.ts:1083-1087` | `sanitizeIds()` replaces empty/invalid `claimIds` arrays with `[actualFallbackId]` (`ev-unknown-unconfirmed`). | `uncitedFlags` reads `0` even when LLM emitted uncited requirements, gates, or steps. |
| `src/lib/pipeline/synthesize.ts:433-465` | `buildExecutedAgentDoneStep()` always emits step 1 as `AGENT_DONE` even when `pagesRead === 0` and all probes errored. | Failed runs still display a green `AGENT_DONE` step 1. |
| `src/lib/pipeline/synthesize.ts:736` | Fallback step 2 sets `consoleUrl: portalUrl ?? safeUrl(resolved.websiteUrl)`. | Consumer homepage (`instagram.com`, `quickbooks.intuit.com`) labeled `"Open Console"`. |
| `src/lib/pipeline/synthesize.ts:377-431, 814` | `buildDefaultDrafts()` and `buildBaselineLadder()` run inside `buildFallbackGuide()`. | Failed runs still show generic redirect URI / scope / privacy drafts and L1-L4 difficulty pills (`Easy`/`Gated`). |
| `src/lib/pipeline/research.ts:272-274, 517-519` | `catch` blocks swallow URL-discovery and claim-extraction errors without setting `partialReasons`. | Run finishes as `partial: false` ("Completed") with `pagesRead: 0` and `claimsExtracted: 0`. |
| `src/lib/pipeline/verify.ts:395-403` | Judge errors leave `OFFICIAL`/`THIRD_PARTY` tags unchanged with only a `judgeNote`. | Unjudged claims remain labeled `OFFICIAL` without marking `partial`. |
| `src/lib/probes/composio-check.ts:163-241, 298` | Matches app name inside Markdown table via `containsWholeTerm` (even substring of `"Plaid MCP"` or with 404 toolkit page), tags result `TESTED`, and overwrites `docsUrl` to `/toolkits/managed-auth` (`line 315`). | `available` (`TESTED`) for 89/101 guides, including wrong-toolkit matches (`plaid_mcp`) and 404 toolkit slugs. |
| `src/lib/rubric.ts:175-199, 242` | `evaluateForUseCase()` unconditionally clears 4 review/security gates when `audience === 'internal'` and forces `L1_TEST = 'ready'` for `api_key_only`. | Unverified assumptions presented as live rubric outcomes. |
| `src/lib/rubric.ts:311-313, 340-343` | `checkClaimIntegrity()` skips non-empty check for `timeModel.*` and returns `valid: true` even when `uncitedSections.length > 0`. | Uncited time ranges and sections pass integrity check silently. |
| `src/components/VerificationLedgerSection.tsx:206-209, 693` | Funnel computes `dropped = extracted - substrPassed - excerptsFailed`; Evidence Explorer badge shows `judgeSupported > 0 ? judgeSupported : excerptsVerified`. | Gmail shows `5 Dropped` (actually 3 `TESTED` + 2 `UNKNOWN`) and `17/22 verified` while hiding `0` judge-confirmed. |
| `src/lib/db.ts:229-231` | `reserveDailyLiveRun()` returns `{ allowed: true }` on Supabase error (non-atomic read-then-upsert too). | Daily run cap silently bypassed on DB failure or concurrency race. |
| `src/lib/db.ts:258-267` | `saveGuide()` blindly upserts `{ onConflict: 'slug' }`. | A partial/failed refresh permanently overwrites the last good guide (and different use cases collide on one row). |
| `src/lib/db.ts:292-326`, `src/components/HomeDirectory.tsx:306` | `listStoredGuides()` drops `partial`, `pagesRead`, and `claimsExtracted`; `readyCount = humanVerified + agentGenerated`. | Failed and partial runs inflate `"Ready Guides"` count to `101`. |

---

## 5. Hard-Coded and Seeded Values Inventory

| Category | Location | Details |
| --- | --- | --- |
| Seeded demo guides (5) | `data/demo-guides/{gmail,slack,github,linkedin,postmark}.json` | Static JSON snapshots all sharing `"generatedAt": "2026-12-22T13:44:23.380Z"`, identical `testedAt`, `durationMs: 0`, `modelUsed: null`, `judgeSupported: 0`, and `"provenance": "agent_generated"` inside the JSON files. |
| `"Human Reviewed"` flags | Supabase `guides.label` (`5` rows) + `src/lib/db.ts:66-72` + `src/app/page.tsx:33` | No reviewer identity, date, or audit record in DB schema (`001_init.sql:7-17`). `page.tsx:33` prioritizes `human_verified` DB rows unconditionally. |
| 100-app seed catalog | `data/seed-apps.json` | 5 `demo` entries with `docsHint`; 95 `library` entries with **no `docsHint`**, all `status: "not_yet_investigated"` in repo. |
| Hardcoded model IDs | `src/lib/llm.ts:9-11`, `src/lib/pipeline/llm.ts:5-6, 39` | `gemini-helium`, `gemini-3.5-flash-lite`, `llama-3.3-70b-versatile`. Duplicate LLM wrappers exist (`src/lib/llm.ts` for `/api/health` vs `src/lib/pipeline/llm.ts` for pipeline) with divergent defaults and pricing table. |
| Stale pricing table | `src/lib/pipeline/llm.ts:16-20` | Only prices `gemini-2.5-*`, returning `estimatedCostUsd: null` for `gemini-3.5-flash-lite` and `openai/gpt-oss-120b`. |
| Hardcoded known ambiguous names | `src/lib/pipeline/resolve.ts:164-180` | Static 15-name `Set` (`mercury`, `apollo`, `atlas`, etc.). |
| Hardcoded Composio prose | `src/lib/probes/composio-check.ts:7-21` | `GENERAL_PROS`, `GENERAL_CONS`, `GENERAL_TRADEOFFS` attached verbatim to every guide. |
| Hardcoded generic drafts & concepts | `src/lib/pipeline/synthesize.ts:356-431` | Fallback concept clarifications and `[PLACEHOLDER]` templates emitted even when research failed. |
| Hardcoded Slack/targeted patch script | `scripts/apply-step-fixes.ts:34-215` | One-off URL replacements and app-specific notes mutated directly into Supabase `guides` rows. |
| Leftover SQLite artifact | `data/oauth-readiness.db` (135,168 bytes) + `package.json:16` (`@libsql/client`) | Unused since Supabase became authoritative. |
| Stale `README.md` | `README.md:24-34, 90-96` | Still documents `gemini-2.5-flash`, `TURSO_DATABASE_URL`, `DATABASE_URL`, `90000ms`, `20/hr`, `4` concurrent, and missing `docs/ARCHITECTURE.md`. |
| Mismatched limiter comments | `src/lib/security/rate-limit.ts:2-3, 72, 123` | Code defaults are `5/hr` and `2` concurrent; comments say `20/hr` and `4`. Also in-memory per serverless instance. |

---

## 6. Reproduced Bugs (Evidence, Root Cause, Proposed Fix, Test)

### P0-1: Instagram shows `Easy` (score 0) with 0 pages read, 0 claims, failed synthesis
- **Severity:** P0 (Critical - false confident rating)
- **Status:** **REPRODUCED**
- **Evidence (Supabase `guides` row `instagram`):** `authType: "oauth2"`, `difficulty: "Easy"`, `triggeredGates: []`, `pagesRead: 0`, `pagesBlocked: 1`, `claimsExtracted: 0`, `partial: true`, `partialReasons: ["Synthesis fallback: LLM JSON failed schema validation: Failed to extract valid JSON from LLM response."]`, `ladder: ["L1_TEST:unknown:Easy", ...]`.
- **Root Cause:**
  1. `data/seed-apps.json:96` has no `docsHint`; grounding is disabled (`GEMINI_USE_SEARCH_GROUNDING=false`), so `research.ts:278-280` fetched only `https://www.instagram.com/` (blocked/JS shell -> `pagesRead: 0`).
  2. Synthesis failed JSON extraction in `src/lib/pipeline/llm.ts:691-693` (no `responseJsonSchema`, no retry with full schema on repair at `llm.ts:663-670`).
  3. `buildFallbackGuide()` (`src/lib/pipeline/synthesize.ts:708`) forced `gates.self_serve_signup = (authType === 'oauth2')` (`true`).
  4. `computeDifficulty()` (`src/lib/rubric.ts:123-124`) unconditionally returned `'Easy'` with `score: 0` because there is no `"Not rated"` state or minimum evidence check.
- **Proposed Fix:** Make `difficulty`, `score`, ladder `status`/`difficulty`, and time ranges nullable (`"Not rated"` / `null`) in `schema.ts` and `rubric.ts`. Enforce that rating requires verified official evidence covering both app registration and production access; otherwise return `difficulty: null` (`Not rated`) with `missingEvidence[]`. Never default `self_serve_signup = true` in fallback.
- **Test:** Unit test passing `pagesRead: 0` / `officialClaims: 0` / failed synthesis with `authType: 'oauth2'` asserts `status === 'failed' | 'partial'`, `difficulty === null`, `score === null`, not `Easy`.

### P0-2: QuickBooks shows `Gated` (score 40), auth `"Unknown"`, after HTTP 429 and 0 pages read
- **Severity:** P0 (Critical - false confident rating + raw error leak in DB)
- **Status:** **REPRODUCED**
- **Evidence (Supabase `guides` row `quickbooks`):** `authType: "unknown"`, `difficulty: "Gated"`, `triggeredGates: []`, `pagesRead: 0`, `pagesBlocked: 1`, `claimsExtracted: 0`, `partial: true`, `scoringRationale` contains `self_serve_signup is false... Gated: self_serve_signup is unavailable` AND raw Groq 429 JSON including a redacted `org_...` organization ID (`sanitizeDisplayMessage()` hides the `org_` ID in UI only, not in DB/API!).
- **Root Cause:**
  1. `defaultFalseGates()` (`src/lib/rubric.ts:373-385`) sets `self_serve_signup: false`.
  2. `buildFallbackGuide()` (`src/lib/pipeline/synthesize.ts:708`) leaves `self_serve_signup = false` when `authType === 'unknown'`.
  3. `computeDifficulty()` (`src/lib/rubric.ts:60, 85-88`) adds `40` and returns `'Gated'` whenever `!gates.self_serve_signup`, conflating `"unknown"` with `"confirmed false"`.
  4. `src/lib/pipeline/llm.ts:418-420` has no backoff/retry or `Retry-After` handling on Groq `429`, and passes raw error JSON into `partialReasons`.
- **Proposed Fix:** Use tri-state gates (`true | false | null`). Return `Not rated` when `self_serve_signup === null` or official evidence is insufficient. Add exponential backoff honoring `Retry-After` for `429`/`5xx` and redact/sanitize provider error payloads before persisting.
- **Test:** Unit test simulating `429` with `Retry-After` and `0` pages read asserts retry happens, `partial`/`failed` status is recorded, `difficulty === null`, and no raw `org_` ID is persisted.

### P0-3: Directory shows `101` `"Ready Guides"` and `0` `"Not Yet Investigated"`, including failed runs and `Unknown`-auth rated apps
- **Severity:** P0 (Critical - misleading directory status)
- **Status:** **REPRODUCED**
- **Evidence:**
  - Supabase has `101` rows (`23` `partial`, `58` with `pagesRead === 0`, `69` with `claimsExtracted === 0`, `10` with `authType === 'unknown'` and a rating).
  - Exact `unknown`-auth rated apps (10): `basecamp (Gated)`, `gusto (Gated)`, `intercom (Gated)`, `miro (Gated)`, **`plaid (Easy, pages=4, claims=6)`**, `posthog (Gated)`, `quickbooks (Gated)`, `snowflake (Gated)`, `supabase (Hard, pages=4, claims=7)`, `trello (Gated)`.
- **Root Cause:**
  1. `listStoredGuides()` (`src/lib/db.ts:292-326`) omits `stats.partial`, `pagesRead`, `claimsExtracted`, and run status from `StoredGuideSummary`.
  2. `src/app/page.tsx:51, 82-87` and `src/app/api/guides/route.ts:51, 82-87` assign every stored DB row a provenance status (`human_verified` or `agent_generated`) with no `partial`/`failed`/`unrated` bucket.
  3. `src/components/HomeDirectory.tsx:306, 979` defines `readyCount = data.counts.humanVerified + data.counts.agentGenerated` and labels the tab `"Ready Guides"`.
  4. `computeDifficulty()` rates `plaid` as `Easy` despite `authType === 'unknown'`.
- **Proposed Fix:** Compute explicit guide state (`rated`, `non_oauth`, `partial`, `failed`, `not_yet_investigated`) from stored evidence and `stats`. Never count `partial`, `failed`, or unrated rows as `"Ready Guides"`. Require `authType` resolved + official evidence before rating. Show separate counts (`Rated`, `Partial / Unrated`, `Failed`, `Not Yet Investigated`).
- **Test:** Directory aggregation test with fixtures for rated, non-OAuth, partial, failed, and uninvestigated rows asserts only complete rated/non-OAuth guides appear in `Ready`.

### P0-4: Composio managed auth shows `"Available"` for Instagram, QuickBooks, Plaid, etc.
- **Severity:** P0 (Critical - false positive tagged `TESTED`)
- **Status:** **REPRODUCED** (with exact content-negotiation nuance!)
- **Evidence:**
  - Plain browser/`fetch` to `https://docs.composio.dev/toolkits/managed-auth` returns HTML (`93,216` bytes) containing `"Loading toolkits..."` with `instagramCount: 0`, `quickbooksCount: 0`, `dubCount: 0`, AND explicitly instructs callers: *"Fetch the toolkit and read its managed auth schemes (`composio_managed_auth_schemes` in the API and Python, `composioManagedAuthSchemes` in TypeScript)"*.
  - However, `src/lib/probes/composio-check.ts:131` sends `Accept: text/html,application/xhtml+xml;q=0.9,text/plain;q=0.8`. Live test with that exact header returned **`text/markdown; charset=utf-8`** (`69,618` bytes, `HAS_IG: true`, `HAS_LOADING: false`) containing a Markdown table of toolkits.
  - Because `composio-check.ts` only checks `containsWholeTerm` on that table:
    - **`plaid`** falsely matched **`[Plaid MCP](/toolkits/plaid_mcp.md)`** (different toolkit!).
    - **`google-drive`** and **`google-calendar`** returned `toolkitDocsStatus: 404` (`toolkitPageFound: false`) because their real Composio slugs lack hyphens, yet were stamped `available` (`TESTED`).
    - **`quickbooks`** `/toolkits/quickbooks` exceeded `maxBytes` (`bytesRead: 409600` > `256KB` cap), yet was stamped `available` (`TESTED`).
    - **`instagram`** live `/toolkits/instagram` HTML has `hasManagedAuthTerm: false`, yet was stamped `available` (`TESTED`).
  - Live call `GET https://backend.composio.dev/api/v3/toolkits/gmail` without an API key returned **`HTTP 401 {"error":{"message":"No authentication provided","code":906,"slug":"Auth_NoAuthProvided"}}`**.
- **Root Cause:** `src/lib/probes/composio-check.ts` does not call the Composio API or inspect `composio_managed_auth_schemes`. It scrapes Markdown/HTML with regex matching (`lines 61-66, 163-241`), marks any match `tag: 'TESTED'` (`line 298`), and overwrites `docsUrl` to `/toolkits/managed-auth` (`line 315`).
- **Proposed Fix:** Query Composio v3 API (`composio_managed_auth_schemes`) using a server-only `COMPOSIO_API_KEY` (never exposed to client/repo). When `COMPOSIO_API_KEY` is unset, request fails, or no exact toolkit slug matches, return `status: 'unknown'` honestly. Never match `foo_mcp` as `foo` or tag a scraped docs list as live API confirmation.
- **Test:** Unit tests mocking (a) missing API key -> `unknown`, (b) API 401/500 -> `unknown`, (c) empty `composio_managed_auth_schemes` -> `not_available`, (d) populated `OAUTH2` scheme -> `available` (with slug check).

### P0-5: Gmail ledger shows 22 claims, 17 substring passes, 0 failed, 5 dropped, 0 judge-confirmed while UI presents claims as verified
- **Severity:** P0 (Critical - misleading verification accounting)
- **Status:** **REPRODUCED**
- **Evidence (`data/demo-guides/gmail.json` & Supabase `gmail`):** `stats = { claimsExtracted: 22, excerptsVerified: 17, excerptsFailed: 0, judgeSupported: 0, judgeDowngraded: 0, durationMs: 0 }`, `evidence.length === 22` (`TESTED: 3, OFFICIAL: 15, THIRD_PARTY: 2, UNKNOWN: 2`). Every `OFFICIAL` item has `judgeNote: "Verified deterministically against fetched official documentation snapshot (no LLM judge run in seed build)."` The same pattern affects all 5 demo guides (`slack: 14/10/0`, `github: 12/8/0`, `linkedin: 14/9/0`, `postmark: 9/5/0`). Plus `8` DB rows have `excerptsVerified > 0` with `judgeSupported === 0`.
- **Root Cause:**
  1. `src/components/VerificationLedgerSection.tsx:206-209` fabricates `droppedCount = extracted - substrPassed - excerptsFailed` (`22 - 17 - 0 = 5`), conflating `TESTED` (3) + `UNKNOWN` (2) items with dropped claims.
  2. `RunStatsSchema` (`src/lib/schema.ts:446-466`) does not store `dropped` (or `unverified`/`nonExcerptCount`), so UI math cannot reconcile.
  3. `src/components/VerificationLedgerSection.tsx:693` renders `st.judgeSupported > 0 ? st.judgeSupported : st.excerptsVerified` -> `"17/22 verified"`, hiding that `0` claims were judge-confirmed.
  4. `src/lib/pipeline/verify.ts:395-403` skips judge failures silently without changing claim status.
- **Proposed Fix:** Add explicit reconciling counters to `RunStatsSchema` (`extracted`, `substringPassed`, `substringFailed`, `judgeConfirmed`, `judgeRejected`, `judgeSkipped`, `nonExcerptItems`, `dropped`, where `extracted === substringPassed + substringFailed + nonExcerptItems + dropped`). Display `"Substring matched (judge not run)"` when `judgeConfirmed === 0`, never `"verified"`. Run the judge reliably or remove unbacked judge badges.
- **Test:** Unit test verifying ledger math invariant across demo + live fixtures (`sum === extracted`) and UI label test verifying `judgeSupported === 0` never renders as `"verified"`.

---

### P1-1: Live run reports `"gemini · ungrounded"` (no web search)
- **Severity:** P1 (High - root cause of 58 zero-page guides)
- **Status:** **REPRODUCED**
- **Evidence:** `0 / 101` Supabase guides have `searchGrounded === true`; `96 / 101` have `searchGrounded === false` (5 demo seeds omit the field). `95 / 100` seed apps in `data/seed-apps.json` have no `docsHint`.
- **Root Cause:** `.env.local` and `.env.example:10` set `GEMINI_USE_SEARCH_GROUNDING=false` (to avoid free-tier grounding 429s). `src/lib/pipeline/research.ts:231` skips URL discovery completely when `isSearchGroundingEnabled()` is `false`, and `classify.ts:144` passes `useSearchGrounding: false`. With no search and no `docsHint`, `research.ts:278-280` only fetches the bare consumer homepage. Also, when grounding IS enabled, `src/lib/pipeline/llm.ts:478-482` omits `responseMimeType: 'application/json'`, risking malformed JSON.
- **Proposed Fix:** Check current official docs for Gemini model/API grounding + structured output support (`@google/genai@3.12.0` exposes `responseJsonSchema`). Support a real web search provider or verified search grounding with retry/backoff, prefer official developer domains, and when search is unavailable, explicitly mark discovery unavailable (`Not rated`) rather than fetching only the consumer homepage. Keep `src/lib/llm.ts` and `src/lib/pipeline/llm.ts` unified.
- **Test:** Integration/unit test confirming ungrounded zero-doc run returns `Not rated` and never synthesizes a full difficulty tier from a marketing homepage.

### P1-2: Failed runs fetch 0 pages and `"Open Console"` links to consumer homepages
- **Severity:** P1 (High)
- **Status:** **REPRODUCED**
- **Evidence:** `29 / 101` guides link `developerPortalUrl` or `steps[1].consoleUrl` to the consumer homepage (`instagram.com/`, `quickbooks.intuit.com/`, `zoom.us/`, `dub.co/`, `posthog.com/`, `asana.com/`, `cal.com/`, `mixpanel.com/`, `spotify.com/`, etc.).
- **Root Cause:** `src/lib/pipeline/synthesize.ts:455, 736` falls back to `resolved.websiteUrl` when `developerPortalUrl` is null, and `src/components/GuideDetailView.tsx:1474-1484` renders any non-null `step.consoleUrl` as `"Open Console"`.
- **Proposed Fix:** Leave `consoleUrl = null` unless resolved/verified as a developer portal or docs URL (never fall back to `canonicalUrl`). Omit the `"Open Console"` button when `consoleUrl` is null.
- **Test:** Unit test asserting fallback guide for unknown/blocked docs sets `step.consoleUrl === null` (not consumer homepage).

### P1-3: Failed runs still show L1-L4 difficulty labels, generic drafts, and `AGENT_DONE` research step
- **Severity:** P1 (High)
- **Status:** **REPRODUCED**
- **Evidence:** `instagram` (`partial: true`, `pagesRead: 0`) and `quickbooks` (`partial: true`, `pagesRead: 0`) both have `draftCount: 3` (`draft-redirect-uri`, `draft-scope-justification`, `draft-privacy-clause`), `ladder` rows stamped with `Easy` / `Gated`, and `step 1` marked `owner: "AGENT_DONE"`. All `58` zero-page guides have an `AGENT_DONE` step 1.
- **Root Cause:** `buildFallbackGuide()` (`src/lib/pipeline/synthesize.ts:713-746, 814`) unconditionally calls `buildBaselineLadder()`, `buildExecutedAgentDoneStep()`, and `buildDefaultDrafts()`. `buildExecutedAgentDoneStep()` marks `AGENT_DONE` even if 0 pages loaded and all probes failed.
- **Proposed Fix:** For unrated/failed/partial runs without verified registration evidence, omit generic drafts and L1-L4 difficulty ratings (use `status: 'unknown'`, `difficulty: null`). Only emit `AGENT_DONE` when at least one meaningful action succeeded; otherwise log failed probe attempts in the Verification Ledger.
- **Test:** Unit test for failed synthesis / 0 pages read asserts `drafts: []`, ladder rungs have `difficulty: null`, and no step claims `AGENT_DONE` research completion.

### P1-4: Gmail shows probes taking `0ms`
- **Severity:** P1 (Medium-High - truthfulness of telemetry)
- **Status:** **REPRODUCED**
- **Evidence:** All 5 `data/demo-guides/*.json` files (`gmail`, `slack`, `github`, `linkedin`, `postmark`) have `"durationMs": 0`, `"modelUsed": null`, and identical `"generatedAt": "2026-12-22T13:44:23.380Z"` + `testedAt` timestamps. `src/components/VerificationLedgerSection.tsx:182` renders `${st.probeErrors} errors · ${formatDuration(st.durationMs)}`, displaying `"0ms"` on Gmail's Probes card.
- **Root Cause:** `data/demo-guides/*.json` are static seeded snapshot files written with `durationMs: 0` (not live runs). The UI formats `0` as `"0ms"` instead of `"Seeded snapshot (timing not recorded)"`.
- **Proposed Fix:** Make `durationMs` nullable (`null` when not timed, e.g., seeded snapshot), store real per-probe `latencyMs` on live runs, and label static snapshots explicitly (`"Static snapshot · not timed"`).
- **Test:** Unit/render test confirming `durationMs: null` (or `0` on snapshot) displays `"Not recorded"` rather than `"0ms"`.

---

### P2-1: Each of the four concept cards repeats its definition twice
- **Severity:** P2 (Clarity)
- **Status:** **REPRODUCED**
- **Evidence:** `src/components/GuideDetailView.tsx:1123-1128` renders BOTH `guide.conceptClarification[key]` AND `CONCEPT_DEFINITIONS[key].definition` in every card. On fallback/partial guides (`instagram`, `quickbooks`, etc.), `buildDefaultConcepts()` (`src/lib/pipeline/synthesize.ts:356-375`) returns generic boilerplate that mirrors `CONCEPT_DEFINITIONS[key].definition` nearly word-for-word (with only `${appName}` inserted).
- **Proposed Fix:** Render only the tailored `conceptClarification[key]` when distinct and meaningful; otherwise fall back to `meta.definition` once (never both). Put the general definition in a tooltip or collapsible line only if genuinely distinct.
- **Test:** Component test asserting a fallback guide renders each concept definition once, not twice.

### P2-2: The `Dub` entry has the domain `"dub"`
- **Severity:** P2 (Clarity)
- **Status:** **REPRODUCED**
- **Evidence:** Supabase row `dub` stores `domain: "dub.co"` and `guide_json.verdictCard.canonicalUrl: "https://dub.co/"`, yet `src/app/page.tsx:69` and `src/app/api/guides/route.ts:69` hardcode `website: ''` for custom guides not in `seed-apps.json`. `src/components/HomeDirectory.tsx:1350-1352` then falls back to `app.slug` (`"dub"`).
- **Proposed Fix:** Include `domain` / `canonicalUrl` in `StoredGuideSummary` (`src/lib/db.ts:238-249, 298`) and populate `website` in `page.tsx` and `/api/guides/route.ts`.
- **Test:** Unit test for custom guide not in `seed-apps.json` asserts directory displays `"dub.co"` rather than `"dub"`.

### P2-3: Product copy says `"zero-guesswork"` and `"verified"` even where nothing was verified
- **Severity:** P2 (Honesty / copy)
- **Status:** **REPRODUCED**
- **Evidence:**
  - `src/app/layout.tsx:26`: `"Zero-guesswork OAuth readiness research & verification."`
  - `src/app/layout.tsx:61`: `"Evidence-verified OAuth setup & production readiness"`
  - `src/components/HomeDirectory.tsx:419`: `"Verified excerpts"` (global hero pill)
  - `src/components/VerificationLedgerSection.tsx:693`: `"17/22 verified"` when `judgeSupported === 0`
  - `src/components/HomeDirectory.tsx:979`: `"Ready Guides"` counting partial/failed runs
- **Proposed Fix:** Replace absolute marketing phrases with honest copy (`"Evidence-backed where found; unrated when blocked"`, `"Substring-checked excerpts"`, `"Saved guides"` vs `"Rated guides"`).

---

### Suspected Scope / Review Tier Issues (Verified in DB)

All 9 apps flagged as suspected are confirmed rated **`Easy` (`score = 0`, `triggeredGates: []`) with `claimsExtracted: 0`**:

| App (`slug`) | DB `authType` | DB `difficulty` | `pagesRead` | `claimsExtracted` | `partial` | Ladder |
| --- | --- | --- | --- | --- | --- | --- |
| `google-calendar` | `oauth2` | `Easy` | `0` | `0` | `false` | `L1-L4: unknown` |
| `google-docs` | `oauth2` | `Easy` | `0` | `0` | `false` | `L1-L4: unknown` |
| `google-drive` | `oauth2` | `Easy` | `0` | `0` | `false` | `L1: conditional, L2-L4: blocked` |
| `google-sheets` | `oauth2` | `Easy` | `0` | `0` | `false` | `L1-L4: conditional` |
| `youtube` | `oauth2` | `Easy` | `0` | `0` | `false` | `L1-L4: conditional` |
| `instagram` | `oauth2` | `Easy` | `0` | `0` | `true` | `L1-L4: unknown` |
| `x-twitter` | `oauth2` | `Easy` | `1` | `0` | `false` | `L1-L4: unknown` |
| `zoom` | `oauth2` | `Easy` | `2` | `0` | `true` | `L1-L4: unknown` |
| `shopify` | `oauth2` | `Easy` | `0` | `0` | `false` | `L1-L4: conditional` |

Every single one got `Easy` because of the unguarded fall-through in `src/lib/rubric.ts:123-124` and `synthesize.ts:1109` (no evidence required for scope tiers, quota review, or marketplace/app review).

---

## 7. Additional Findings Worth Addressing in Phase 2

1. **Duplicate LLM routers:** `src/lib/llm.ts` (used by `/api/health`) and `src/lib/pipeline/llm.ts` (used by pipeline) have different defaults (`gemini-helium` vs `gemini-3.5-flash-lite` in `.env.example`), different retry/failover logic, and neither honors `Retry-After` or retries `429`/`5xx` with backoff.
2. **Error/timeout gaps:** `src/lib/llm.ts:140` and `src/lib/pipeline/llm.ts:356` fail over on `429`/`500`/`503` but omit `502`/`504`. `src/lib/pipeline/llm.ts:663-670` JSON repair omits the target schema and `useSearchGrounding` compatibility with `responseJsonSchema`.
3. **Single-row DB collision:** `supabase/migrations/001_init.sql:9` puts `unique` on `slug` alone (not `(slug, use_case)`), so saving a different use-case overwrites the default row, and failed refreshes overwrite good guides.
4. **Daily cap bypass & non-atomicity:** `POST /api/generate` (`src/app/api/generate/route.ts`) skips `reserveDailyLiveRun()`, and `reserveDailyLiveRun()` (`src/lib/db.ts:204-233`) is a non-atomic read-then-upsert that fails open.
5. **Broken well-known probe entries in `data/steps-audit-report.json`:** The 8 remaining `BROKEN` URL flags are external `/.well-known/*` probes returning HTTP `500` (`brevo`, `webex`), `502` (`quickbooks`), or `fetch failed` (`webflow`).
6. **Stale docs & artifacts:** `README.md` references old Gemini/Turso config and missing `docs/ARCHITECTURE.md`; `data/oauth-readiness.db` and `@libsql/client` remain unused; `package.json` lacks a `lint` script.
7. **Notice on `src/lib/security/ssrf.ts`:** SSRF guard itself is solid (20/20 unit tests passing; checks scheme, ports 80/443, embedded credentials, internal hostnames, IPv4/IPv6/mapped/NAT64/6to4 ranges, DNS lookup, redirect re-validation up to 5 hops, body size limit). Keep intact during Phase 2.

---

## 8. Recommended Phase 2 Order (Awaiting User Approval)

Follow the brief's exact order, one bug per commit with its test:
1. **A. Honest states** (`schema.ts`, `rubric.ts`, `synthesize.ts`): nullable `difficulty`/`score`/ladder/time, tri-state gates, `"Not rated"` when official evidence does not cover both registration and production access, no `AGENT_DONE` / generic drafts / consumer `"Open Console"` on failed runs.
2. **B. Directory & cache** (`db.ts`, `page.tsx`, `/api/guides`, `HomeDirectory.tsx`): separate `Rated` vs `Partial/Unrated` vs `Failed` vs `Not Yet Investigated`; never overwrite a good guide on failed refresh; fix `Dub` domain (`dub.co`); require explicit reviewer + date metadata before showing `"Human Reviewed"`; unify `llm.ts` and add `lint` script.
3. **C. Research & retries** (`research.ts`, `classify.ts`, `llm.ts`): real search/grounding discovery preferring official domains, `429`/`5xx` backoff honoring `Retry-After`, `responseJsonSchema` + 1 repair retry with full schema, explicit JS-only/blocked docs handling, redacted error messages.
4. **D. Verification** (`verify.ts`, `schema.ts`, `rubric.ts`, `VerificationLedgerSection.tsx`): real claim-ID checks (stop padding uncited items with fallback IDs), reconciling ledger math, run judge or mark unjudged honestly (never `"verified"` when `judgeSupported === 0`), honest `durationMs: null` for static snapshots.
5. **E. Composio API** (`composio-check.ts`): call Composio v3 API `composio_managed_auth_schemes` with server-only `COMPOSIO_API_KEY`; return `unknown` when key is missing, call fails, or exact slug does not match.
6. **F. Guide page & P2 copy** (`GuideDetailView.tsx`, `layout.tsx`, `HomeDirectory.tsx`): clean unrated view showing what is known, what failed, and next step; remove duplicate concept definitions; replace `"zero-guesswork"` / unbacked `"verified"` wording.
7. **G. Backup & approved regeneration**: export/back up current 101 Supabase rows before running small, resumable batches with a user-approved spending limit.

---

**Phase 1 complete. Waiting for your approval before making any code, data, or Supabase changes in Phase 2.**
