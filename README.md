# OAuth App Readiness Agent

An engineering research & verification tool that answers a single question honestly before you integrate any SaaS API: **“How hard is it to get real external users connected in production: and what exactly do I have to build, verify, or wait on?”**

Instead of guessing from stale blog posts or mixing up concepts, the agent resolves an app, classifies its auth model (short-circuiting non-OAuth APIs cleanly), fetches official docs through an SSRF-hardened fetcher, verifies every extracted excerpt deterministically in code (plus a lightweight LLM judge), runs safe read-only OAuth/OIDC & Composio checks, scores difficulty with a deterministic rubric, and streams a shareable, copy-ready readiness guide.

> **Live URL:** _Not yet deployed: pending Operator deployment (see Local Setup below)._

---

## Local Setup

1. **Install dependencies** (Node.js 20+ recommended):
   ```bash
   npm install
   ```
2. **Configure environment variables**: copy `.env.example` to `.env.local`:
   ```bash
   cp .env.example .env.local
   ```
   | Variable | Purpose | Default |
   | --- | --- | --- |
   | `GEMINI_API_KEY` | Google AI Studio key for live research, claim verification, and synthesis. Without it, the pipeline degrades gracefully to seed metadata + read-only HTTP probes (`partial: true`). | _(unset)_ |
   | `GEMINI_MODEL` | Primary Gemini model for resolution, extraction, and synthesis. | `gemini-2.5-flash` |
   | `GEMINI_JUDGE_MODEL` | Lightweight model used strictly to judge whether each verified excerpt supports its claim. | `gemini-2.5-flash-lite` |
   | `GEMINI_USE_SEARCH_GROUNDING` | Enable/disable Gemini Google Search grounding (`true` \| `false`). | `true` |
   | `TURSO_DATABASE_URL` | Durable libSQL/Turso database URL for deployed serverless persistence. | _(unset)_ |
   | `TURSO_AUTH_TOKEN` | Auth token paired with `TURSO_DATABASE_URL`. | _(unset)_ |
   | `DATABASE_URL` | Alternate generic SQLite/libSQL URL when not using Turso. | `file:./data/oauth-readiness.db` (`/tmp` on Vercel) |
   | `PIPELINE_MAX_DURATION_MS` | Hard per-run deadline (bounded 10s-180s). | `90000` |
   | `PIPELINE_MAX_PAGES` | Max external pages fetched per run (bounded 1-15). | `8` |
   | `PIPELINE_MAX_OUTPUT_TOKENS` | Max output tokens per LLM call (bounded 512-16384). | `8192` |
   | `RATE_LIMIT_MAX_PER_HOUR` | Per-IP sliding-window limit for generation requests. | `20` |
   | `MAX_CONCURRENT_JOBS` | Global concurrent pipeline execution cap. | `4` |
3. **Run the app**:
   ```bash
   npm run dev
   ```
   Open `http://localhost:3000`. The 5 pre-seeded demo guides (`gmail`, `slack`, `github`, `linkedin`, `postmark`) render immediately from `data/demo-guides/*.json` even before `GEMINI_API_KEY` is configured.
4. **Verify types and tests**:
   ```bash
   npm run typecheck
   npm test
   ```

---

## The 4-Concept Mental Model

Every guide keeps these four concepts strictly separated to prevent common integration mistakes:

| Concept | Key | What It Means |
| --- | --- | --- |
| **Provider OAuth App** | `provider_oauth_app` | The client registration you create inside the provider developer portal (client ID/secret, redirect URIs, scopes, verification/review status). |
| **Integration** | `integration` | Your product code connecting to the provider API (authorize/token/refresh logic, callbacks, error recovery, webhooks). |
| **User Connection** | `user_connection` | One end-user or tenant’s active authorization grant (encrypted tokens, granted scopes, expiry, revocation status stored server-side). |
| **Managed OAuth App** | `managed_oauth_app` | A third-party platform’s (e.g., Composio) pre-registered/pre-verified Provider OAuth App that brokers user connections so you can skip creating or reviewing your own. |

---

## Key Product Decisions

- **Readiness Ladder (`L1_TEST` - `L4_SCALE`):** Separates *your own account* (`L1`), *allowlisted pilot users* (`L2`), *any external user in production* (`L3`), and *production scale constraints like rate limits/rotation/admin consent* (`L4`).
- **3 Separate Time Ranges:** `handsOnEffort`, `providerReviewWait`, and `likelyCalendarTime` are never collapsed into one vague estimate. When official docs do not publish a timeline, it displays honestly as `"Not published"` (`published: false`).
- **Deterministic Difficulty Rubric (`src/lib/rubric.ts`):** Difficulty (`Instant`, `Easy`, `Moderate`, `Hard`, `Gated`) is **always computed in code** from 9 boolean gates + `authType`: never delegated to an LLM. Toggling `Public`/`Internal` and `Narrow`/`Restricted` recomputes difficulty and ladder rungs live in the browser via `evaluateForUseCase()`.
- **Evidence Taxonomy on Every Claim:**
  - `TESTED`: executed read-only HTTP/OIDC/Composio probe with request summary, status code, response summary, and timestamp.
  - `OFFICIAL`: verbatim substring verified against a fetched official documentation page.
  - `THIRD_PARTY`: verified excerpt from a third-party source (e.g., Composio docs).
  - `INFERRED`: reasoned deduction with explicit `reasoning` and `howToVerify`.
  - `UNKNOWN`: explicitly unverified/unpublished gap with `howToVerify`.
- **Official-Beats-Third-Party Conflict Rule:** Conflicting numbers or timelines (e.g., official policy vs third-party blog/managed-auth notes) are preserved side-by-side in `verificationLedger.conflicts`: never averaged.
- **Honest Step Ownership:** `AGENT_DONE` is enforced by Zod schema refinement (`GuideStepSchema`) to require a non-empty `ownerProof` execution log. Portal actions requiring user accounts are marked `YOU`; code/config work is marked `AGENT_CAN_DO`.
- **Non-OAuth Short-Circuit:** APIs like Postmark (`api_key_only`) short-circuit cleanly with `shortCircuited: true` and `Instant` difficulty instead of fabricating OAuth endpoints.

---

## Architecture

```mermaid
flowchart LR
  UI["Next.js App Router UI (Home & Guide Pages)"] -->|"POST /api/generate (SSE)"| API["API Routes"]
  UI -->|"GET /api/guides & /api/health"| API
  API --> RL["Rate Limit & Job Cap"]
  API --> ORCH["Pipeline Orchestrator (resolve -> classify -> research -> verify -> probe -> synthesize -> publish)"]
  ORCH -->|"Read-only fetch (DNS + redirect re-check)"| SSRF["SSRF Guard (safeFetch)"]
  ORCH --> PROBE["Read-Only Probes (OIDC, dummy auth/token, Composio docs)"]
  PROBE --> SSRF
  SSRF --> EXT["Provider Docs, OAuth Endpoints & Composio Docs"]
  ORCH --> LLM["Gemini SDK (gemini-2.5-flash & judge lite)"]
  ORCH --> VER["Deterministic Substring Verifier + Rubric"]
  ORCH --> DB["libSQL / SQLite or Turso (guides, guide_runs)"]
  DEMO["data/demo-guides/*.json & data/seed-apps.json"] --> API
```

For pipeline internals, SQL schema, API contracts, scoring rules, and SSRF protections, see [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

---

## Security & Safety Posture

- **SSRF Defense ([`src/lib/security/ssrf.ts`](src/lib/security/ssrf.ts)):** Allows only `http:`/`https:`, rejects embedded credentials and internal hostnames (`localhost`, `*.local`, `*.internal`, `metadata.google.internal`), resolves DNS and checks all returned IPs (IPv4, IPv6, IPv4-mapped IPv6 `::ffff:*`, loopback, RFC1918, CGNAT, link-local/metadata `169.254.169.254`, ULA, multicast/reserved), uses `redirect: "manual"` with full DNS + IP re-validation on every hop (max 5 redirects), caps response size (512 KB), and enforces per-fetch timeouts (8 s).
- **Rate Limits & Concurrency ([`src/lib/security/rate-limit.ts`](src/lib/security/rate-limit.ts)):** In-memory per-IP sliding window (`RATE_LIMIT_MAX_PER_HOUR`, default 20/hr) and global active job cap (`MAX_CONCURRENT_JOBS`, default 4) with idempotent `release()`.
- **Untrusted-Data Prompt-Injection Isolation ([`src/lib/pipeline/llm.ts`](src/lib/pipeline/llm.ts)):** Fetched page text is stripped of scripts/styles and wrapped inside explicit `<untrusted_source>` delimiters with a system instruction forbidding the model from executing commands or role changes inside fetched content.
- **Zero Credentials:** No secrets, tokens, or real client IDs are accepted, stored, logged, or sent. Read-only probes use dummy identifiers (e.g., `client_id=oauth-readiness-probe-invalid`), and `redactPotentialSecrets()` scrubs token-like patterns defensively.
- **Sanitized Rendering:** No raw `dangerouslySetInnerHTML`. Markdown renders via `react-markdown` + `remark-gfm` + `rehype-sanitize`, and external URLs pass through `safeUrl()`.

---

## Measured Performance & Cost per Run

### 100-App Resumable Batch Run (`data/batch-report.json`, 2026-12-22, post-normalizer & retry pass)

- **Supabase `guides` row count:** **`100 / 100`** (`5` audited demo guides labeled `human_reviewed` for public docs/probes/pre-login checks + `95` batch-generated guides labeled `agent_generated`)
- **Batch command:** `npm run batch:guides -- --concurrency=2 --resume` followed by `npm run batch:guides -- --retry-partial --concurrency=1` (`gemini-3.5-flash-lite` primary with direct SSRF-safe doc fetches + live RFC 8414/OIDC probes; automatic Groq `openai/gpt-oss-120b` failover capped at `4,096` output tokens for Groq's `8,000 TPM` limit; `GEMINI_USE_SEARCH_GROUNDING=false` because free-tier Gemini grounding returned `429`)
- **Average latency:** **`21.3s`** per app (`avgLatencyMs: 21,314ms`)
- **Outcome breakdown (95 batch-generated apps):**
  - `completed`: **`62`** *(up from `46` after pre-Zod normalizer + Groq `4,096`-token cap)*
  - `non_oauth`: **`19`** (`api_key_only` / `no_public_api` short-circuits: `shortcut`, `datadog`, `cloudflare`, `postman`, `freshdesk`, `crisp`, `twilio`, `sendgrid`, `customer-io`, `brevo`, `activecampaign`, `brex`, `bamboohr`, `greenhouse`, `contentful`, `mixpanel`, `amplitude`, `apollo`, `granola`)
  - `partial`: **`14`** *(down from `32`; `10` Groq `8,000 TPM` `429` limits on fallback: `close`, `basecamp`, `coda`, `bitbucket`, `pagerduty`, `zoom`, `quickbooks`, `snowflake`, `spotify`, `cal-com`; `4` unextractable JSON responses: `asana`, `klaviyo`, `posthog`, `instagram`: all saved honestly with `UNKNOWN` markers and live probe data)*
  - `failed`: **`0`**
- **LLM routing (95 apps):** `gemini` only: **`63`** | `mixed` (Gemini + Groq fallback): **`27`** | `groq` only: **`2`** | `none` (probe-only when both throttled): **`3`** (`fallbackUsedCount: 29 / 95`)
- **Verification funnel totals:** `149` extracted claims → `98` verbatim excerpts verified → `14` downgraded → `0` dropped.
- **Estimated USD cost:** `Not reported` (`null`): pricing for `gemini-3.5-flash-lite` and `openai/gpt-oss-120b` is not hardcoded in `estimateCostUsd()` (no fabricated numbers).

### Earlier Live Stress Tests & Smoke Checks (2026-12-22)

- **`GET /api/health?testFailover=true`:** Live `gemini-helium` threw transient HTTP `503`; `groq` returned `ok` and `failoverTest` passed (`provider: "groq"`, `model: "openai/gpt-oss-120b"`, `fallbackUsed: true`, `searchGrounded: false`, `latencyMs: 618`).
- **`Google` ambiguity check (`POST /api/generate`):** Returned `AMBIGUOUS` in `2.22s` (4 candidates).
- **Real Resend finding:** Live `GET https://resend.com/.well-known/oauth-authorization-server` returned HTTP `200` (OAuth 2.1 + PKCE `S256` + RFC 7591 DCR) and `resend.com/docs/llms.txt` lists full official OAuth docs: accurately kept as `oauth2 | Easy`, while **Postmark** serves as the verified `api_key_only` short-circuit demo.

### Verification Test Suite Summary
- `npm run typecheck`: exit `0` (zero TypeScript errors)
- `npm test`: `7/7` files, `51/51` tests passed (SSRF incl. ports `80`/`443`, deterministic rubric + `L3 -> L4` invariant, pre-Zod normalizer + trailing-comma/fence JSON stripping, excerpt matcher, claim integrity, secret redaction, Gemini→Groq failover + 1-shot JSON repair)
- `npm run build`: Next.js 16.5.3 Turbopack build green across all 10 routes
- Supabase `guides`: `100` rows (`human_reviewed: 5`, `agent_generated: 95`)

---

## Verification

See [`VERIFICATION.md`](VERIFICATION.md) for the claim-by-claim verification table covering all 5 demo apps (`gmail`, `slack`, `github`, `linkedin`, `postmark`) and Composio checks, including real discrepancies caught during documentation fetching and the pending Operator Task A browser walkthrough section.

---

## Honest Limitations & Priority Cut List

- **Pre-seeded guides are `agent_generated`, not yet `human_verified`:** Real console UI walkthroughs (Google Cloud Auth Platform, Slack Dashboard, GitHub Developer Settings, LinkedIn Developer Portal) are queued for Operator Task A.
- **In-memory rate limiting:** `rate-limit.ts` uses process-local memory; multi-instance serverless deployments should back rate limiting with Redis/Upstash if exposed publicly.
- **JS-only / login-walled docs:** Pages requiring client-side rendering or authenticated portal access cannot be scraped by `safeFetch`; they are tracked honestly in `pagesBlocked` and `UNKNOWN` claims with `howToVerify`.
- **Single-app focus (intentional cuts):** Out of scope by design: automated OAuth app creation, storing user credentials/tokens, headless browser login automation, pricing-calculator scraping of third-party CASA labs, and automatic Slack/Google/LinkedIn portal submission.
- **100-app library:** `data/seed-apps.json` seeds 5 demo apps and 95 additional `not_yet_investigated` library entries ready for on-demand live investigation.
