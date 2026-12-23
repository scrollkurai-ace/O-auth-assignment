# Verification Log: OAuth App Readiness Agent

This document tracks factual verification of claims produced for the OAuth App Readiness Agent against real official documentation fetches, read-only HTTP/OIDC probes, and pre-login browser portal checks.

- **Legend (`Verdict`)**: `Confirmed` | `Corrected` | `Unverifiable`
- **Honesty & Provenance Policy:**
  - The **5 audited demo guides** (`gmail`, `slack`, `github`, `linkedin`, `postmark`) are marked `label = 'human_reviewed'` in Supabase **solely for their public documentation, verbatim excerpt checks (49/49 matched), live read-only probes, and pre-login portal redirects**: authenticated post-login portal UI screens were intentionally NOT entered per hard-stop rules.
  - All **95 batch-generated guides** remain labeled `agent_generated`.
  - No walkthroughs, probe logs, errors, or numbers below are staged or fabricated.

---

## 1. Demo Guide Claim-by-Claim Audit (≥ 8 Checked Claims per Demo App)

Every `OFFICIAL` and `THIRD_PARTY` excerpt stored in `data/demo-guides/*.json` was checked deterministically with `verifyExcerptInText()` from [`src/lib/pipeline/verify.ts`](src/lib/pipeline/verify.ts) against the fetched page snapshots; every `TESTED` row reflects a real read-only HTTP probe using `User-Agent: OAuthReadinessAgent/0.1 (+read-only-probe)` and dummy client identifiers (zero credentials).

### Gmail (10 audited claims: `data/demo-guides/gmail.json`, 22 evidence items)
| App | Claim | Agent Output | Source/Attempt Reality | Verdict | Fix Made |
| --- | --- | --- | --- | --- | --- |
| Gmail | `gm-o1` Testing user cap | Up to 100 test users in Testing mode | HTTP 200 `support.google.com/cloud/answer/15549945?hl=en`: verbatim `"Projects configured with a publishing status of Testing are limited to up to 100 test users listed in the OAuth consent screen."` | Confirmed | Stored verbatim as `gm-o1`. |
| Gmail | `gm-o2` Internal user type | Restricted to Google Cloud Organization members | HTTP 200 `support.google.com/cloud/answer/15549945?hl=en`: external accounts receive `org_internal`. | Confirmed | Stored verbatim as `gm-o2`. |
| Gmail | `gm-o3` Testing refresh token TTL | 7-day expiry for non-identity scopes | HTTP 200 `developers.google.com/identity/protocols/oauth2?hl=en`: confirmed 7-day expiry for External Testing beyond `openid`/`email`/`profile`. | Confirmed | Stored as `gm-o3` and high-severity gotcha `gm-g1`. |
| Gmail | `gm-o4` Live refresh token limit | 100 refresh tokens per user per client ID | HTTP 200 `developers.google.com/identity/protocols/oauth2?hl=en`: oldest token silently invalidated above 100. | Confirmed | Stored verbatim as `gm-o4`. |
| Gmail | `gm-o5` Scope tier (`gmail.labels`) | Non-sensitive / Sensitive / Restricted excerpt check | HTTP 200 `developers.google.com/workspace/gmail/api/auth/scopes`: initial draft skipped `gmail.addons.current.action.compose`, causing `verifyExcerptInText()` mismatch. | Corrected | Replaced `gm-o5` with exact verbatim substring including `Sensitive scopes` heading boundary. |
| Gmail | `gm-o6/o7` `gmail.readonly`, `gmail.modify` | Classified as Restricted scopes | HTTP 200 `developers.google.com/workspace/gmail/api/auth/scopes`: confirmed verbatim restricted classification. | Confirmed | Mapped into `restrictedGatesDelta`. |
| Gmail | `gm-o8/o10` Brand vs restricted review SLA | Brand 2-3 business days; restricted "several weeks" | Brand doc states `"typically takes 2-3 business days"`; restricted doc states `"can potentially take several weeks"` with no fixed upper bound. | Unverifiable | Split time model (`published: false` for fixed total SLA); logged `gm-u1` as `UNKNOWN`. |
| Gmail | `gm-o11/o12` Domain + demo video | Search Console + Unlisted English YouTube demo | HTTP 200 `restricted-scope-verification` & `sensitive-scope-verification`: confirmed both requirements verbatim. | Confirmed | Added as required gates & prerequisites. |
| Gmail | `gm-u2` ADA CASA naming & fees | Older guides used Tier 2/3 & fixed dollar fees | `appdefensealliance.dev` uses Assurance Levels **AL1** (lab-reviewed self-assessment) vs **AL2** (lab-tested hands-on assessment); no public fixed dollar fee table published. | Corrected | Updated `gm-u2` to state **AL1 vs. AL2** explicitly; kept fees `UNKNOWN`. |
| Gmail | `gm-t1..t3` Live OIDC + dummy probes | PKCE S256 advertised, no DCR, dummy client rejected | `GET accounts.google.com/.well-known/openid-configuration` → `200` (`["plain","S256"]`, no `registration_endpoint`); `GET /o/oauth2/v2/auth` → `302`; `POST oauth2.googleapis.com/token` → `400 invalid_request` / `401 invalid_client`. | Confirmed | Logged as `TESTED` (`gm-t1`-`gm-t3`); console redirects to `accounts.google.com` SSO wall. |

### Slack (9 audited claims: `data/demo-guides/slack.json`, 14 evidence items)
| App | Claim | Agent Output | Source/Attempt Reality | Verdict | Fix Made |
| --- | --- | --- | --- | --- | --- |
| Slack | `sl-o1` Docs domain migration & v2 scopes | Bot (`scope=`) vs user (`user_scope=`) scopes | `api.slack.com/authentication/oauth-v2` redirected to HTTP 200 `docs.slack.dev/authentication/installing-with-oauth/`. | Confirmed | Updated all `sourceUrl` citations to canonical `docs.slack.dev`. |
| Slack | `sl-o2` Token rotation TTL | 12-hour access token + single-use refresh | HTTP 200 `docs.slack.dev/authentication/using-token-rotation/`: `"With token rotation, it expires every 12 hours."` | Confirmed | Stored verbatim as `sl-o2`. |
| Slack | `sl-o3` Rotation irreversibility | Cannot turn off once enabled | HTTP 200 `docs.slack.dev/authentication/using-token-rotation/`: `"Token rotation may not be turned off once it's turned on"`. | Confirmed | Flagged as blocker gotcha `sl-g2`. |
| Slack | `sl-o5` Marketplace adoption gate | Min 10 active workspaces / 20 MAU (28d) | HTTP 200 `slack-marketplace-app-guidelines-and-requirements/`: confirmed verbatim threshold. | Confirmed | Stored as `sl-o5`. |
| Slack | `sl-o6` LLM-training prohibition | Cannot use Slack data to train LLMs | HTTP 200 `slack-marketplace-app-guidelines-and-requirements/`: confirmed verbatim ban. | Confirmed | Stored as `sl-o6`. |
| Slack | `sl-o7/o8` Support SLA & 90-day free tier | 2 business-day support reply; 90-day history | HTTP 200 `slack-marketplace-app-guidelines-and-requirements/`: confirmed both verbatim. | Confirmed | Stored as `sl-o7`, `sl-o8`. |
| Slack | `sl-u1` Marketplace review turnaround SLA | Review SLA in days/weeks | `docs.slack.dev/slack-marketplace/review-process/` returned HTTP `404`; guidelines page omits Slack's own review SLA. | Unverifiable | Set `providerReviewWait.published = false`; logged `sl-u1` as `UNKNOWN`. |
| Slack | `sl-c1/c2` Composio Standard vs Legacy split | Generic `"available"` on index match | HTTP 200 `docs.composio.dev/toolkits/slack`: verbatim `"Standard... higher rate limits, does not receive the four message triggers. Legacy is not approved by Slack and gets lower rate limits, but it receives every Slack trigger."` | Corrected | Updated [`src/lib/probes/composio-check.ts`](src/lib/probes/composio-check.ts) to always check `/toolkits/slack` and return `available_with_limits`. |
| Slack | `sl-t1..t3` Live probes & portal wall | `oauth.v2.access` HTTP 200 `ok:false`; `/apps` wall | `POST /api/oauth.v2.access` → `200 {"ok":false,"error":"invalid_code"}`; `GET /.well-known/openid-configuration` → `200`; `api.slack.com/apps` shows inline login wall (no HTTP redirect, no `Create New App` pre-login). | Confirmed | Logged `sl-t3` gotcha (`sl-g1`) and inline-login note. |

### GitHub (9 audited claims: `data/demo-guides/github.json`, 12 evidence items)
| App | Claim | Agent Output | Source/Attempt Reality | Verdict | Fix Made |
| --- | --- | --- | --- | --- | --- |
| GitHub | `gh-o1` OAuth App vs GitHub App | GitHub recommends GitHub Apps (fine-grained) | HTTP 200 `differences-between-github-apps-and-oauth-apps`: confirmed verbatim. | Confirmed | Highlighted in guide summary & nuances. |
| GitHub | `gh-o2` Token expiry | 1h install tokens; 8h default expiring user tokens | HTTP 200 `differences-between-github-apps-and-oauth-apps`: confirmed verbatim. | Confirmed | Stored as `gh-o2`. |
| GitHub | `gh-o2+` Expiring tokens mandate (Jan 5, 2027) | Expiring tokens optional | Public docs `creating-an-oauth-app` warn starting **Jan 5, 2027**, newly registered GitHub Apps and OAuth apps on GitHub.com will only support expiring user access tokens. | Corrected | Documented upcoming policy mandate in `VERIFICATION.md`. |
| GitHub | `gh-o3` Centralized vs per-repo webhooks | GitHub Apps centralize webhooks | HTTP 200 `differences-between-github-apps-and-oauth-apps`: confirmed verbatim. | Confirmed | Stored as `gh-o3`. |
| GitHub | `gh-o4` PKCE recommendation | Strongly recommends `S256` (`plain` unsupported) | HTTP 200 `authorizing-oauth-apps`: confirmed verbatim. | Confirmed | Stored as `gh-o4`. |
| GitHub | `gh-o5` Token generation cap | Secondary snippet claimed `"2,000/hour"` | Official `authorizing-oauth-apps` does NOT contain `"2,000"`; verbatim text states `"limit of ten tokens... per user/application/scope combination, and a rate limit of ten tokens created per hour."` | Corrected | Replaced unverified `2,000/hr` with official `10/hr` rule (`gh-o5`). |
| GitHub | `gh-o6/o7` REST API rate limits | 5,000/hr base (15,000/hr GHEC); GitHub Apps scale | HTTP 200 `rate-limits-for-the-rest-api`: confirmed verbatim. | Confirmed | Stored as `gh-o6`, `gh-o7`. |
| GitHub | `gh-c1` Composio managed auth | OAuth2 available; notes OAuth vs GitHub App | HTTP 200 `docs.composio.dev/toolkits/github`: confirmed. | Confirmed | Stored as `gh-c1`. |
| GitHub | `gh-t1..t3` Live probes & login wall | Well-known 404; `/settings/developers` redirects | `/.well-known/oauth-authorization-server` → `404`; `/.well-known/openid-configuration` → `404`; `GET /settings/developers` → `302 /login`; `POST /login/oauth/access_token` → `404 {"error":"Not Found"}`. | Confirmed | Logged `TESTED` (`gh-t1`-`gh-t3`) and `YOU` owner for portal step. |

### LinkedIn (9 audited claims: `data/demo-guides/linkedin.json`, 14 evidence items)
| App | Claim | Agent Output | Source/Attempt Reality | Verdict | Fix Made |
| --- | --- | --- | --- | --- | --- |
| LinkedIn | `li-o1` 3-legged vs 2-legged OAuth | Supports Member & Application Authorization | HTTP 200 `learn.microsoft.com/.../authentication/authentication`: confirmed. | Confirmed | Stored as `li-o1`. |
| LinkedIn | `li-o2` Access token lifespan | 60-day TTL (`expires_in: 5184000`) | HTTP 200 `authorization-code-flow`: `"Currently, all access tokens are issued with a 60-day lifespan."` | Confirmed | Stored as `li-o2`. |
| LinkedIn | `li-o3` Programmatic refresh tokens | Restricted to approved partners | HTTP 200 `authorization-code-flow`: `"Programmatic refresh tokens are available for a limited set of partners."` | Confirmed | Highlighted as gating blocker. |
| LinkedIn | `li-o4` Sign In with LinkedIn (OIDC) | Self-serve Product (`openid`/`profile`/`email`) | HTTP 200 `sign-in-with-linkedin-v2`: confirmed self-serve. | Confirmed | Documented in `scopeComparison`. |
| LinkedIn | `li-o5` Share on LinkedIn | Self-serve Product (`w_member_social`) | HTTP 200 `share-on-linkedin`: confirmed self-serve. | Confirmed | Documented in `scopeComparison`. |
| LinkedIn | `li-o6/o7` Community Management API | Vetted Product; Standard Tier requires screencast | HTTP 200 `community-management-overview?view=li-lms-2026-11`: confirmed verbatim. | Confirmed | Triggers `Gated` default tier via `computeDifficulty()`. |
| LinkedIn | `li-o8` Advertising API Development Tier | Cannot create new ad accounts in Dev Tier | HTTP 200 `getting-started?view=li-lms-2026-11`: confirmed. | Confirmed | Stored as `li-o8`. |
| LinkedIn | `li-u1/u2` Review SLA & legacy Ads URLs | Legacy `/marketing/advertising-api/...` URLs | Two legacy URLs returned HTTP `404`; overview pages omit review SLAs. | Unverifiable | Cited only HTTP 200 URLs; logged `li-u1` & `li-u2` as `UNKNOWN`. |
| LinkedIn | `li-t1..t3` Live probes & portal redirect | OIDC lacks PKCE/DCR; `/developers/apps` wall | `GET /oauth/.well-known/openid-configuration` → `200` (no PKCE/DCR); `POST /oauth/v2/accessToken` → `400 "client_secret" is missing`; browser check confirmed `/developers/apps` → `/developers/login` and `/developers/` → `developer.linkedin.com`. | Confirmed | Logged `TESTED` (`li-t1`-`li-t3`). |

### Postmark (8 audited claims: `data/demo-guides/postmark.json`, 9 evidence items)
| App | Claim | Agent Output | Source/Attempt Reality | Verdict | Fix Made |
| --- | --- | --- | --- | --- | --- |
| Postmark | `pm-o1` Server Token auth header | Static `X-Postmark-Server-Token` (no OAuth) | HTTP 200 `postmarkapp.com/developer/api/overview`: confirmed verbatim. | Confirmed | Short-circuited `authType: "api_key_only"`, `difficulty: "Instant"`. |
| Postmark | `pm-o2` Account Token auth header | `X-Postmark-Account-Token` from API Tokens tab | HTTP 200 `postmarkapp.com/developer/api/overview`: confirmed verbatim. | Confirmed | Stored as `pm-o2`. |
| Postmark | `pm-o3` Non-sending test token | `POSTMARK_API_TEST` header value | HTTP 200 `postmarkapp.com/developer/api/overview`: confirmed verbatim. | Confirmed | Stored as `pm-o3`. |
| Postmark | `pm-o4` TLS endpoint | Enforces HTTPS at `https://api.postmarkapp.com` | HTTP 200 `postmarkapp.com/developer/api/overview`: confirmed verbatim. | Confirmed | Stored as `pm-o4`. |
| Postmark | `pm-t1/t2` Well-known OAuth/OIDC | Both 404 (no OAuth server) | `GET /.well-known/oauth-authorization-server` → `404`; `GET /.well-known/openid-configuration` → `404`. | Confirmed | Logged `TESTED` (`pm-t1`, `pm-t2`). |
| Postmark | `pm-t3` Unauthenticated `/server` probe | HTTP 401 `ErrorCode: 10` | `GET https://api.postmarkapp.com/server` → `401 {"ErrorCode":10,...}`. | Confirmed | Logged `TESTED` (`pm-t3`). |
| Postmark | `pm-c1` Composio auth type | `API Key` (46 tools), not OAuth | HTTP 200 `docs.composio.dev/toolkits/postmark`: lists `API Key`; note `composio-check.ts` heuristic saw generic `"managed auth"` chrome on a live run. | Confirmed | Demo JSON accurately records `API Key`; logged heuristic edge case. |
| Postmark | `pm-u1` Account outbound approval | Anti-spam approval outside OAuth setup | Not published as an OAuth SLA on API overview doc. | Unverifiable | Logged `pm-u1` honestly as `UNKNOWN`. |

---

## 2. Real Bug Catches & Verification Corrections (Resend, Stripe & Pipeline)

| App | Claim | Agent Output | Source/Attempt Reality | Verdict | Fix Made |
| --- | --- | --- | --- | --- | --- |
| **Resend** | Auth scheme (`api_key_only` vs `oauth2`) | Earlier assumption expected Resend to be API-key-only | **Live Dec 2026 verification proves Resend IS OAuth 2.1 + PKCE + RFC 7591 DCR:** `GET https://resend.com/.well-known/oauth-authorization-server` returned **HTTP `200`** (`issuer: "https://api.resend.com"`, `authorization_endpoint: "/oauth/authorize"`, `token_endpoint: "/oauth/token"`, `registration_endpoint: "/oauth/register"`, `scopes_supported: ["full_access","emails:send"]`, `code_challenge_methods_supported: ["S256"]`). `https://resend.com/docs/llms.txt` lists full official OAuth docs (`/docs/guides/building-a-resend-oauth-client.md`, `/docs/api-reference/oauth/register.md`, `authorize.md`, `token.md`, `revoke.md`). | Confirmed (`oauth2`) | Refused to falsify Resend to `api_key_only` (live HTTP 200 proof contradicts that assumption). Tightened [`src/lib/pipeline/classify.ts`](src/lib/pipeline/classify.ts) so `oauth2` requires explicit OAuth endpoints/registration docs, AND kept `probeOAuth()` running in parallel so real RFC 8414 discovery overrides ungrounded LLM guesses. **Postmark** remains the verified `api_key_only` short-circuit demo. |
| **Stripe** | L3 vs L4 Readiness Ladder consistency | `L3_PRODUCTION: "blocked"` alongside `L4_SCALE: "ready"` | Logical impossibility: scale cannot be `ready` while production external access is `blocked`. | Corrected | Added deterministic `enforceLadderInvariant()` in [`src/lib/rubric.ts`](src/lib/rubric.ts) (called in both `evaluateForUseCase()` and `synthesize.ts`) capping `L4_SCALE` to `"blocked"` with note `"Capped by L3 Production blocker"`. Covered by Vitest. |
| **Batch (22/32 partials)** | Synthesis Zod validation drift | `ladder[].status` synonyms (`"Available"`, `"GATED"`) and `openQuestions: [{ question }]` failed Zod | 15+7 partial guides fell back solely due to casing/synonym/fence/trailing-comma formatting drift. | Corrected | Added `stripTrailingCommasAndFences()` (`llm.ts`), `normalizeLlmSynthesisPayload()` (`synthesize.ts`), and `preprocess` hook in `generateJson()`, plus unit tests in [`tests/normalizer-and-invariant.test.ts`](tests/normalizer-and-invariant.test.ts). |
| **Batch (Groq TPM)** | Free-tier Groq `429` under `concurrency=2` | Burst fallback calls hit `openai/gpt-oss-120b` on-demand TPM cap | `12` guides fell back to partial during concurrent runs. | Corrected | Added `4s-5.2s` jitter spacing when `--concurrency=1` in [`scripts/generate-remaining.ts`](scripts/generate-remaining.ts) and re-ran `--retry-partial --concurrency=1`. |

---

## 3. Live Read-Only Probes Executed (`oauth-probe.ts`, 2026-12-22T14:31-14:32Z)
| App | Duration | PKCE / DCR / Portal Wall | Key `TESTED` Responses |
| --- | --- | --- | --- |
| Gmail | `2.85s` | `PKCE=true`, `DCR=null`, `portalWall=true` | `GET accounts.google.com/.well-known/oauth-authorization-server` → `200`; `GET /o/oauth2/v2/auth` → `302`; `POST oauth2.googleapis.com/token` → `400 invalid_request`; `console.cloud.google.com/apis/credentials` → redirected to `accounts.google.com` |
| Slack | `2.91s` | `PKCE=null`, `DCR=null`, `portalWall=false` (inline gate) | `GET slack.com/.well-known/openid-configuration` → `200`; `POST /api/openid.connect.token` → `200`; `api.slack.com/apps` → `200` (inline login gate confirmed in browser check) |
| GitHub | `4.65s` | `PKCE=null`, `DCR=null`, `portalWall=true` | `GET /.well-known/oauth-authorization-server` → `404`; `GET /.well-known/openid-configuration` → `404`; `github.com/settings/developers` → redirected to `/login` |
| LinkedIn | `2.31s` | `PKCE=null`, `DCR=null`, `portalWall=null` | `www.linkedin.com/.well-known/*` → `404`; browser check confirmed `/developers/apps` → `/developers/login` and `/developers/` → `developer.linkedin.com` |
| Postmark | `3.47s` | `PKCE=null`, `DCR=null`, `portalWall=true` | `GET /.well-known/oauth-authorization-server` → `404`; `GET /.well-known/openid-configuration` → `404`; `account.postmarkapp.com/login` → `202` |
| Resend | `2.99s` | `PKCE=true`, `DCR=true`, `portalWall=true` | `GET resend.com/.well-known/oauth-authorization-server` → `200` (`issuer=https://api.resend.com`, DCR + PKCE S256); `GET /oauth/authorize` → `400`; `POST /oauth/token` → `401 invalid_client`; `resend.com/api-keys` → redirected to `/login` |

---

## 4. 100-App Batch Run Summary (`data/batch-report.json`)
See [`README.md`](README.md) for the latest aggregate breakdown after the `--retry-partial --concurrency=1` cleanup pass (`0` failed, all `100 / 100` guides persisted in Supabase Postgres).

---

## 5. Phase 1 & Phase 2 Step Truthfulness & 2026 Freshness Audit Catches (`scripts/audit-steps.ts`)

All `101` Supabase guide rows (`100` seed + live `dub` run) and `490` unique URLs were checked via SSRF-safe `safeFetch` (`HEAD` with `GET` fallback) plus read-only browser checks on the 5 demo apps and top high-impact providers (hard stop at login/bot walls; `linear.app/settings/api` triggered a bot check and was stopped immediately without bypassing).

| App | Step/Claim | Before (Issue Found) | After (Verified Reality) | Evidence |
| --- | --- | --- | --- | --- |
| **Slack** | `sources` & Step 5 Marketplace review URL | `https://docs.slack.dev/slack-marketplace/review-process/` returned HTTP `404` | Replaced with live `https://docs.slack.dev/slack-marketplace/slack-marketplace-review-guide/` (`HTTP 200`); added `2026-11-02` 30-day low-usage resubmit cooldown note | Live browser + `safeFetch` GET `200` |
| **Google Drive** | Step 2 & `developerPortalUrl` | Referenced legacy `"OAuth Consent Screen"` without `consoleUrl` (`null`) | Updated to `"Configure Google Auth Platform audience and scopes"`, `https://console.cloud.google.com/auth/overview` (`AUTH_WALL` to `accounts.google.com`), CASA `AL1/AL2` note | Live `safeFetch` + `support.google.com/cloud/answer/15549945` `HTTP 200` |
| **Google Sheets** | Step 3 & `developerPortalUrl` | Pointed to retired `/apis/credentials/consent` & legacy `"OAuth consent screen"` | Updated to Google Auth Platform (`https://console.cloud.google.com/auth/overview`) with `Personal`/`Internal`/`External` + CASA `AL1/AL2` note | Live `safeFetch` + `support.google.com/cloud/answer/15549945` `HTTP 200` |
| **Gmail** | `support.google.com/cloud/answer/15549945` & `7454865` | `HEAD` probe reported `404` during automated scan | Both verified live **`HTTP 200`** on `GET` & in browser (`©2026 Google`, Google Auth Platform, `Personal` exemption, CASA `AL1/AL2` links) | Live browser + `safeFetch` GET `200` |
| **GitHub** | `docs.github.com/.../creating-an-oauth-app` | Checked 2026 policy freshness | Confirmed recommendation for GitHub Apps over OAuth Apps + mandatory expiring user access tokens starting **January 5, 2027** | Live browser `HTTP 200` |
| **ActiveCampaign** | Composio toolkit URL | `/toolkits/activecampaign` returned HTTP `404` | Replaced with live `https://docs.composio.dev/toolkits/active_campaign` (`HTTP 200`) | `safeFetch` GET `200` |
| **Cal.com** | Composio toolkit URL | `/toolkits/cal-com` returned HTTP `404` | Replaced with live `https://docs.composio.dev/toolkits/cal` (`HTTP 200`) | `safeFetch` GET `200` |
| **X (Twitter)** | Composio URL, portal URL & PKCE | `/toolkits/x-twitter` returned `404`; `developerPortalUrl` was `null` | Replaced with `/toolkits/twitter` (`HTTP 200`, managed auth `not_available`) + `https://developer.x.com/en/portal/dashboard` (`AUTH_WALL`) + OAuth 2.0 PKCE note | `safeFetch` GET `200` |
| **Zoho CRM** | Composio URL & portal URL | `/toolkits/zoho-crm` returned `404`; `developerPortalUrl` was `null` | Replaced with `/toolkits/zoho` (`HTTP 200`, managed auth `available`) + `https://api-console.zoho.com/` (`AUTH_WALL`) | `safeFetch` GET `200` |
| **Loom** | Composio toolkit URL | `/toolkits/loom` returned HTTP `404` | Replaced with `https://docs.composio.dev/toolkits/managed-auth` (`status: unknown`, explicit note that no standalone `/toolkits/loom` page exists) | `safeFetch` GET `404` verified |
| **Notion** | Authorization docs URL | `developers.notion.com/docs/authorization` redirected | Updated canonical URL to `https://developers.notion.com/guides/authorization/overview` (`HTTP 200`) | `safeFetch` + browser check |
| **Discord** | OAuth2 docs URL | `discord.com/developers/docs/topics/oauth2` redirected | Updated canonical URL to `https://docs.discord.com/developers/topics/oauth2` (`HTTP 200`) | `safeFetch` GET `200` |
| **Reddit** | `developerPortalUrl` & Step 2 | `developerPortalUrl` was `null`; audit falsely flagged `www.reddit.com` as third-party | Added `https://www.reddit.com/prefs/apps` (`AUTH_WALL` `403`); scoped own-domain rule in `scripts/audit-steps.ts` | `safeFetch` `403` auth gate |
| **All 100 legacy rows** | Non-excerpt Unicode em/en-dashes | `139` non-excerpt `\u2014`/`\u2013` characters persisted inside Supabase rows | Normalized via `stripLongDashesDeep()` (preserving verbatim `excerpt` strings) and re-validated via `GuideSchema.parse()` | `scripts/apply-step-fixes.ts` (`100` rows updated) |

*Note on `hubspot` & `linear` & `stripe` & `airtable`*: Live docs verified `HTTP 200` (`stripe` Connect OAuth, `linear` OAuth 2.0 + PKCE, `airtable` S256 PKCE, `hubspot` redirects `/docs/api/oauth-quickstart-guide` to `/docs/apps/legacy-apps/authentication/oauth-quickstart-guide`). Consoles hit login walls cleanly (`dashboard.stripe.com`, `airtable.com/login`, `app.notion.com`), and `linear.app/settings/api` hit a bot check where execution stopped immediately.

---

## 6. Post-Audit Trust Fixes, Groq 413 Fix & 101-Guide Render Check (2026-12-23)

- **Supabase 101-guide read-only render audit (`data/backups/audit-101-render.json`):**
  - `101` total rows checked directly via read-only `SELECT`.
  - `22` render rated (`Instant`: 3, `Easy`: 10, `Moderate`: 4, `Hard`: 4, `Gated`: 1). All `22` have `OFFICIAL` evidence and `pagesRead > 0`.
  - `79` render `Not rated` (previously stored ungrounded difficulty strings).
  - **`0`** guides render rated without `OFFICIAL` evidence.
  - Demo 5 (`gmail`, `slack`, `github`, `linkedin`, `postmark`) all SSR-render cleanly with rating, steps, drafts, and Verification Ledger (`reviewedBy` and `reviewedAt` remain `null`, so effective provenance renders `agent_generated` until supplied by a human reviewer).
- **Instagram `ev-3` root cause & fix:**
  - `step6` failed deterministic excerpt matching because the live page text used `"You’re required to connect your app to a business that has completed Business Verification before you can publish your app."` while the extractor emitted `"You are required..."`.
  - General fix in `normalizeForMatch()` (`src/lib/pipeline/verify.ts`): strip inline markdown backticks and normalize unambiguous English contractions while still rejecting altered words/numbers.
  - Result in `step7` (`data/backups/step7/instagram.json`): `excerptsFailed` dropped from `1` to `0`, and `domain_or_business_verification = true` (`ev-3`) and `manual_review = true` (`ev-1`) were both confirmed. `instagram` rendered `Not rated` solely because `self_serve_signup` was left `unknown` instead of inferring it from the 15-app cap.
- **Groq HTTP 413 fix & forced-Groq dry run (`data/backups/step8-groq/`):**
  - Added verbatim relevance-based passage compaction (`selectRelevantPassages()` + `compactPromptForGroq()` in `src/lib/pipeline/llm.ts`) and 2-page / `<= 9,600`-char batching in `src/lib/pipeline/research.ts`.
  - When extraction fails on both providers, `runState` is `failed`, a clear Retry error is emitted, and `orchestrator.ts` / `db.ts` refuse to save the run as a guide.
  - Forced-Groq (`GEMINI_API_KEY` unset, `openai/gpt-oss-120b`) dry runs:
    - `clerk`: `pagesRead: 8`, `claimsExtracted: 8`, `excerptsVerified: 7`, `excerptsFailed: 0`, `judgeSupported: 3`, `judgeRejected: 4`, `0` HTTP 413 errors.
    - `linear`: `pagesRead: 8`, `claimsExtracted: 8`, `excerptsVerified: 7`, `excerptsFailed: 0`, `judgeSupported: 7`, `judgeRejected: 0`, `authType: "oauth2"`, `0` HTTP 413 errors.
    - Both hit Groq free-tier `8,000 TPM` `429` + 45s timeout during subsequent batches/synthesis, so both honestly stayed `partial` / `Not rated`.
- **Secret scan:** `98` tracked files and full git history checked against `.env.local` secret values: `0` real secret values found. Only synthetic unit-test fixtures matched regexes (`tests/composio-check.test.ts`, `tests/redact.test.ts`, `tests/tavily-search.test.ts`).

---

## 7. Reviewer's Real OAuth Setup Attempts (Fill In After Manual Testing)

<!-- REAL_OAUTH_SETUP_ATTEMPTS_START -->
*Status: Pending manual reviewer testing. No authenticated portal actions, account creations, or app review submissions were performed by the agent.*

| App | Reviewer Name | Date (YYYY-MM-DD) | Rung Reached (`L1`/`L2`/`L3`/`L4`) | Actual Time Spent | Console / Review Friction Observed | Notes vs. Guide Output |
| --- | --- | --- | --- | --- | --- | --- |
| Gmail | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| Slack | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| GitHub | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| LinkedIn | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| Postmark | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
| _Other app_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ | _TBD_ |
<!-- REAL_OAUTH_SETUP_ATTEMPTS_END -->
