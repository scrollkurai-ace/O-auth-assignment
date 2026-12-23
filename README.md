# OAuth App Readiness Agent

An engineering research and verification tool that answers one question honestly before you integrate any SaaS API: **"How hard is it to get real external users connected in production, and what exactly do I have to build, verify, or wait on?"**

The agent resolves an app, classifies its auth model (short-circuiting non-OAuth APIs only when backed by an official excerpt), searches official docs via Tavily (decoupled from LLM extraction), fetches pages through an SSRF-hardened fetcher (3 MB cap), verifies every extracted excerpt deterministically in code plus a strict LLM claim judge, runs read-only OAuth/OIDC and Composio API v3.1 checks, judges every rubric gate against its verbatim `OFFICIAL` excerpt alone, scores difficulty deterministically in code (`Not rated`, `At least <level>`, or exact tier), and streams a shareable readiness guide.

> **Live app:** https://o-auth-assignment.vercel.app/

---

## Local Setup & Environment Variables

1. **Install dependencies** (Node.js 20+ recommended):
   ```bash
   npm install
   ```
2. **Copy `.env.example` to `.env.local`** (never commit `.env.local` or hardcode keys):
   ```bash
   cp .env.example .env.local
   ```
3. **Run `supabase/migrations/001_init.sql`** in your Supabase SQL Editor to create `guides`, `jobs`, and `usage_limits` with RLS enabled.
4. **Start locally:**
   ```bash
   npm run dev
   ```
   Open `http://localhost:3000`. The 5 demo guides (`gmail`, `slack`, `github`, `linkedin`, `postmark`) render immediately from `data/demo-guides/*.json` or Supabase.
5. **Run checks:**
   ```bash
   npm run typecheck
   npm test
   npm run build
   ```

### Environment Variables (by Name)

| Variable | Required | Purpose | Default / Notes |
| --- | --- | --- | --- |
| `GEMINI_API_KEY` | Primary LLM | Google AI Studio key for extraction, claim judge, gate judge, and synthesis | Unset degrades to Groq or probe-only |
| `GOOGLE_API_KEY` | Alternate | Optional alias read when `GEMINI_API_KEY` is unset | Unset |
| `GEMINI_MODEL` | Optional | Primary Gemini model ID | `gemini-3.5-flash-lite` |
| `GEMINI_FAST_MODEL` | Optional | Fast judge model ID | `gemini-3.5-flash-lite` |
| `GEMINI_JUDGE_MODEL` | Optional | Alternate judge model alias if `GEMINI_FAST_MODEL` is unset | `gemini-3.5-flash-lite` |
| `GEMINI_USE_SEARCH_GROUNDING` | Optional | Toggle Gemini native search grounding (`true` / `false`) | `false` (avoids free-tier 429; uses Tavily instead) |
| `GROQ_API_KEY` | Fallback LLM | Groq API key for auto-failover on Gemini `429`/`500`/`503`/timeout | Unset disables fallback |
| `GROQ_MODEL` | Optional | Groq chat model ID | `openai/gpt-oss-120b` |
| `NEXT_PUBLIC_SUPABASE_URL` | Required (DB) | Supabase project URL | Public project URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Optional (DB) | Supabase anon/publishable key (listed in `.env.example`; not read directly in `src/`/`scripts/`) | Public anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | Required (DB) | Server-only Supabase service role key (never expose to client bundles) | Server-only secret |
| `TAVILY_API_KEY` | Recommended | Web search provider for official doc discovery (basic search, max 5/app, 15 min cache) | Unset falls back to seed `docsHint` only |
| `BRAVE_SEARCH_API_KEY` | Optional | Alternate search provider fallback if `TAVILY_API_KEY` is unset | Unset |
| `BRAVE_API_KEY` | Optional | Alias for `BRAVE_SEARCH_API_KEY` | Unset |
| `SERPER_API_KEY` | Optional | Alternate search provider fallback | Unset |
| `COMPOSIO_API_KEY` | Optional | Server-only Composio Platform project key (`ak_*`) for API v3.1 `composio_managed_auth_schemes` check | Unset reports `Unknown` |
| `PIPELINE_MAX_DURATION_MS` | Optional | Hard per-run deadline (10s to 180s) | `45000` |
| `PIPELINE_MAX_PAGES` | Optional | Max external pages fetched per run (1 to 15) | `8` |
| `PIPELINE_MAX_OUTPUT_TOKENS` | Optional | Max output tokens per LLM call (512 to 16384) | `8192` |
| `RATE_LIMIT_MAX_PER_HOUR` | Optional | Per-IP sliding-window request cap | `5` |
| `MAX_CONCURRENT_JOBS` | Optional | Global concurrent pipeline execution cap | `2` |
| `MAX_DAILY_LIVE_RUNS` | Optional | DB-backed daily global live run cap via `usage_limits` | `50` |
| `TURSO_DATABASE_URL` | Unused legacy | Mentioned only in `src/app/api/health/route.ts` storage mode check; Supabase is the authoritative store | Leave unset |

---

## The 4-Concept Mental Model

Every guide separates these four concepts:

| Concept | Key | Definition |
| --- | --- | --- |
| **Provider OAuth App** | `provider_oauth_app` | The client registration created inside the provider developer portal (client ID/secret, redirect URIs, scopes, review status). |
| **Integration** | `integration` | Your product code implementing authorize/token/refresh flows, callbacks, webhooks, and error recovery. |
| **User Connection** | `user_connection` | One end-user or tenant's active authorization grant (encrypted tokens, granted scopes, expiry, revocation status). |
| **Managed OAuth App** | `managed_oauth_app` | A third-party platform's (e.g., Composio) pre-registered Provider OAuth App that brokers user connections. |

---

## Key Product & Trust Decisions

- **No Verdict Without Evidence:** Difficulty, ladder status, and time ranges are nullable. `Not rated` is valid output. A score of `0` never maps to `Easy` unless every gate is confirmed `false` by official evidence.
- **Per-Gate Excerpt Judging (`src/lib/pipeline/synthesize.ts`):** Gate claims always prefer verified `OFFICIAL` excerpts over `TESTED` probes. Each gate is judged strictly against its verbatim excerpt sentence alone; generic `"supports OAuth"` sentences never confirm `self_serve_signup=true` or `no_public_access=false`.
- **Lower-Bound Ratings (`At least <level>`):** Both app registration (`self_serve_signup`) and a production access path must be proven from verified `OFFICIAL` excerpts. If friction gates confirm `Moderate` or `Hard` while other gates remain `null`, the UI and Markdown display `At least Moderate` / `At least Hard` and list every unknown gate so missing data never makes an app look easier.
- **Monotonic Readiness Ladder (`L1_TEST` - `L4_SCALE`):** `enforceLadderInvariant()` prevents any later rung from showing `ready` when an earlier required rung is `blocked`.
- **3 Separate Time Ranges:** `handsOnEffort`, `providerReviewWait`, and `likelyCalendarTime` stay distinct and display `Not published` when official docs omit them.
- **Provider-Sized Extraction & Fail-Closed Storage:** Gemini extracts from up to `42,000` chars; Groq compacts `<untrusted_web_content>` blocks verbatim (prioritizing registration, review, and scope lines) and batches 2 pages / `<= 9,600` chars to avoid HTTP `413`. If claim extraction fails on both providers (or quota `429` hits on an unrated run), `runState` is `failed`, a clear Retry error is emitted, and the run is never saved as a guide.
- **Reviewer Attribution Policy:** `human_verified` (`Human Reviewed`) is only displayed when both `reviewedBy` and `reviewedAt` are explicitly supplied.

---

## Architecture

```mermaid
flowchart LR
  UI["Next.js App Router UI (/, /jobs/[id], /guide/[slug])"] -->|"POST /api/jobs & SSE"| API["API Routes"]
  API --> RL["Per-IP, Concurrency & Daily DB Limits"]
  API --> ORCH["Pipeline Orchestrator (resolve -> classify -> probe -> research -> verify -> synthesize -> publish)"]
  ORCH --> SEARCH["Tavily Basic Search (max 5/app, cached)"]
  ORCH --> SSRF["SSRF Guard safeFetch (3 MB cap, redirect DNS/IP re-check)"]
  ORCH --> PROBE["Read-Only Probes (OIDC, dummy auth/token, Composio API v3.1)"]
  PROBE --> SSRF
  SSRF --> EXT["Official Dev Docs & OAuth Endpoints"]
  ORCH --> LLM["LLM Router (Gemini primary -> Groq fallback with verbatim compaction)"]
  ORCH --> VER["Deterministic Substring Matcher + Claim Judge + Per-Gate Judge + Rubric"]
  ORCH --> DB["Supabase Postgres (guides, jobs, usage_limits)"]
```

---

## Security & Secret Hygiene

- **SSRF defense (`src/lib/security/ssrf.ts`):** Allows only `http:`/`https:`, rejects credentials and private/internal/metadata IPs (IPv4, IPv6, `::ffff:*`), enforces manual redirect hops with full DNS + IP re-validation, 3 MB doc fetch cap, and per-fetch timeouts.
- **Prompt-injection isolation (`src/lib/pipeline/llm.ts`):** Fetched text is stripped of scripts/styles and wrapped inside `<untrusted_web_content>` tags with strict untrusted-data instructions.
- **Secret redaction (`src/lib/security/redact.ts`):** Redacts Gemini (`AIza*`, `AQ.*`), Groq (`gsk_*`), Tavily (`tvly-*`), Composio (`ak_*`), OpenAI (`sk-*`), and JWT-like tokens.
- **Secret scan (2026-12-23):** Scanned all `98` tracked files and full git history against `.env.local` secret values: `0` real secret values found. Regex hits appeared only in synthetic unit-test fixtures (`tests/composio-check.test.ts`, `tests/redact.test.ts`, `tests/tavily-search.test.ts`).

---

## Measured Results (2026-12-23)

### Read-Only Audit of All 101 Stored Supabase Guides (`data/backups/audit-101-render.json`)
- **Total rows:** `101`
- **Render rated (all backed by `OFFICIAL` evidence + `pagesRead > 0`):** `22` (`Instant`: 3, `Easy`: 10, `Moderate`: 4, `Hard`: 4, `Gated`: 1)
- **Render `Not rated`:** `79` (all `79` previously stored a difficulty without sufficient evidence; now rendered honestly as `Not rated`)
- **Rated without `OFFICIAL` evidence:** **`0`**
- **Demo 5 (`gmail`, `slack`, `github`, `linkedin`, `postmark`):** All 5 render full guides (SSR-verified HTML 113 KB to 179 KB, rating + steps + drafts + verification ledger). Their DB `label` is `human_reviewed`, but effective provenance renders `agent_generated` (`effectiveHumanReviewed: 0`) until `reviewedBy` and `reviewedAt` are filled in by the reviewer.

### Latest Dry Runs (Zero Supabase Writes)

**1. Gemini + Tavily (`data/backups/step7/`, 12 Tavily credits total):**
| App | Run State | Rating | Auth | Pages | Verified / Extracted (Fail) | Judge (OK / Rej / Skip) | Provider (Fallback) | Composio | Latency |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `resend` | `partial` | `Not rated` | `oauth2` | 8 | 5 / 10 (3) | 5 / 0 / 0 | `gemini` (false) | `available` | 16.9s |
| `instagram` | `partial` | `Not rated` | `oauth2` | 8 | 6 / 7 (0) | 5 / 1 / 0 | `gemini` (true) | `available` | 26.4s |
| `clerk` | `partial` | `Not rated` | `unknown` | 8 | 0 / 0 (0) | 0 / 0 / 0 | `gemini` (true) | `unknown` | 15.1s |
| `linear` | `partial` | `Not rated` | `unknown` | 8 | 0 / 0 (0) | 0 / 0 / 0 | `groq` (true) | `available` | 39.0s |

**2. Forced Groq Path After HTTP 413 Fix (`data/backups/step8-groq/`, `GEMINI_API_KEY` unset):**
| App | Run State | Rating | Auth | Pages | Verified / Extracted (Fail) | Judge (OK / Rej / Skip) | HTTP 413 Errors | Latency |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `clerk` | `partial` | `Not rated` | `unknown` | 8 | 7 / 8 (0) | 3 / 4 / 0 | `0` | 45.1s |
| `linear` | `partial` | `Not rated` | `oauth2` | 8 | 7 / 8 (0) | 7 / 0 / 0 | `0` | 45.0s |

*(Both hit Groq free-tier 8,000 TPM `429` and the 45s timeout on later batches/synthesis, so neither was rated; zero HTTP 413 errors occurred and 7 verbatim excerpts verified on each.)*

### Test & Build Verification
- `npm run typecheck`: exit `0`
- `npm test`: `18` test files, `104` tests passed
- `npm run build`: Next.js `16.5.3` Turbopack build exit `0`

---

## Known Limitations

- **Supabase still contains the pre-fix 101 snapshot:** `79` older rows render `Not rated` until regenerated against a live key/quota budget (backed up at `data/backups/supabase-backup-2026-12-22.json`, gitignored).
- **Free-tier LLM TPM limits:** Gemini grounded search returns `429` on free-tier keys (`GEMINI_USE_SEARCH_GROUNDING=false`), and Groq on-demand `openai/gpt-oss-120b` enforces `8,000 TPM`, so multi-batch extraction + synthesis can hit `429` inside the 45s deadline.
- **Free-tier daily quotas:** Live generation uses free-tier daily quotas; when they run out, a run returns a partial guide if any official claim was verified, otherwise a Retry message.
- **JS-only / login-walled docs:** Providers whose developer docs require JS execution or sign-in (e.g., QuickBooks `developer.intuit.com`) are flagged honestly in `pagesBlocked` and `Not rated`.
- **In-memory per-IP rate limiting:** `rate-limit.ts` is process-local; `usage_limits` in Supabase enforces the global daily live-run cap.
- **Real OAuth console submissions intentionally unperformed:** See [`VERIFICATION.md`](VERIFICATION.md) for the reviewer's marked section to log real OAuth app setup attempts.
