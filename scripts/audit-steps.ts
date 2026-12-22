import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { safeFetch } from '../src/lib/security/ssrf';
import type { Guide } from '../src/lib/schema';

// Load .env.local without external dotenv dependency
function loadEnvLocal() {
  const envPath = path.join(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed
      .slice(eq + 1)
      .trim()
      .replace(/^['"]|['"]$/g, '');
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

loadEnvLocal();

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
if (!supabaseUrl || !serviceKey) {
  console.error('Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local');
  process.exit(1);
}

const supabase = createClient(supabaseUrl, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

type UrlStatus =
  | 'OK'
  | 'AUTH_WALL'
  | 'RATE_LIMITED'
  | 'EXPECTED_PROBE'
  | 'BROKEN'
  | 'PLACEHOLDER'
  | 'INVALID';

interface UrlCheckResult {
  url: string;
  status: UrlStatus;
  httpStatus: number | null;
  finalUrl: string;
  note: string;
}

interface GuideFlag {
  kind:
    | 'BROKEN_URL'
    | 'PLACEHOLDER_URL'
    | 'THIRD_PARTY_AS_OFFICIAL'
    | 'STALE_2026'
    | 'VAGUE_STEP'
    | 'MISSING_DONE_WHEN'
    | 'WALL_OF_TEXT'
    | 'UNPROVEN_AGENT_DONE'
    | 'UNCITED_STEP'
    | 'LONG_DASH';
  severity: 'high' | 'medium' | 'low';
  location: string;
  detail: string;
}

interface GuideAudit {
  slug: string;
  appName: string;
  label: string;
  authType: string;
  difficulty: string;
  partial: boolean;
  stepsCount: number;
  urlsChecked: number;
  brokenUrls: number;
  authWalls: number;
  staleFlags: number;
  vagueSteps: number;
  wallOfTextSteps: number;
  uncitedSteps: number;
  unprovenAgentDone: number;
  longDashCount: number;
  totalFlags: number;
  weightedScore: number;
  flags: GuideFlag[];
}

const PLACEHOLDER_HOST_RE = /^(?:www\.)?(?:example\.com|example\.org|your-app\.com|yourdomain\.com|app\.example\.com|localhost|127\.0\.0\.1)$/i;
const THIRD_PARTY_HOST_RE = /(?:^|\.)(?:medium\.com|dev\.to|stackoverflow\.com|reddit\.com|news\.ycombinator\.com|composio\.dev|zapier\.com|nango\.dev|paragon\.com|merge\.dev|pipedream\.com|substack\.com|hashnode\.dev)$/i;
const LOGIN_REDIRECT_RE = /(?:\/login|\/signin|\/sign-in|\/auth\/login|\/sso|accounts\.google\.com|\/oauth\/authorize|\/oauth2\/auth)/i;
const VAGUE_PHRASE_RE = /\b(?:configure your oauth settings|follow the prompts|set up credentials|follow the instructions|complete the setup|fill in the required fields|as needed)\b/i;
const WELL_KNOWN_OR_TOKEN_PROBE_RE = /(?:\/\.well-known\/(?:oauth-authorization-server|openid-configuration)|\/oauth2?(?:\/v[0-9]+)?\/token$|\/login\/oauth\/token$|\/auth\/v1\/oauth\/token$|\/oauth\/mcp$)/i;
const GOOGLE_SLUGS = new Set([
  'gmail',
  'google-calendar',
  'google-drive',
  'google-docs',
  'google-sheets',
  'youtube',
  'google-ads',
  'bigquery',
]);

function countWords(text: string): number {
  return text
    .trim()
    .split(/\s+/)
    .filter(Boolean).length;
}

function isPlaceholderUrl(raw: string): boolean {
  if (/\[[A-Z0-9_-]+\]/i.test(raw)) return true;
  try {
    const parsed = new URL(raw);
    return PLACEHOLDER_HOST_RE.test(parsed.hostname);
  } catch {
    return true;
  }
}

async function checkUrl(rawUrl: string): Promise<UrlCheckResult> {
  if (!rawUrl || !rawUrl.startsWith('http')) {
    return { url: rawUrl, status: 'INVALID', httpStatus: null, finalUrl: rawUrl, note: 'Non-HTTP URL' };
  }
  if (isPlaceholderUrl(rawUrl)) {
    return {
      url: rawUrl,
      status: 'PLACEHOLDER',
      httpStatus: null,
      finalUrl: rawUrl,
      note: 'Placeholder host or bracketed token',
    };
  }

  // HEAD first, GET fallback for servers returning 403/404/405/501 or refusing HEAD (e.g. support.google.com)
  let res = await safeFetch(rawUrl, { method: 'HEAD', timeoutMs: 5000, maxRedirects: 5 });
  if (
    res.status === 404 ||
    res.status === 405 ||
    res.status === 501 ||
    res.status === 400 ||
    res.status === 403 ||
    res.status === null
  ) {
    res = await safeFetch(rawUrl, {
      method: 'GET',
      timeoutMs: 5000,
      maxRedirects: 5,
      maxBytes: 128 * 1024,
    });
  }

  const finalUrl = res.finalUrl || rawUrl;
  const code = res.status;

  if (code === 401 || code === 403) {
    return {
      url: rawUrl,
      status: 'AUTH_WALL',
      httpStatus: code,
      finalUrl,
      note: `HTTP ${code} (likely auth/bot gate, valid console entry point)`,
    };
  }
  if (code === 429) {
    return { url: rawUrl, status: 'RATE_LIMITED', httpStatus: code, finalUrl, note: 'HTTP 429 rate limited' };
  }
  if (code && code >= 200 && code < 300) {
    if (finalUrl !== rawUrl && LOGIN_REDIRECT_RE.test(finalUrl)) {
      return {
        url: rawUrl,
        status: 'AUTH_WALL',
        httpStatus: code,
        finalUrl,
        note: `Redirected to login gate (${finalUrl})`,
      };
    }
    return { url: rawUrl, status: 'OK', httpStatus: code, finalUrl, note: `HTTP ${code}` };
  }
  if (WELL_KNOWN_OR_TOKEN_PROBE_RE.test(rawUrl) && (code === 404 || code === 405 || code === 400)) {
    return {
      url: rawUrl,
      status: 'EXPECTED_PROBE',
      httpStatus: code,
      finalUrl,
      note: `Expected discovery/POST-only endpoint probe response (HTTP ${code})`,
    };
  }
  if (code === 404 || code === 410 || (code && code >= 500) || code === null) {
    return {
      url: rawUrl,
      status: 'BROKEN',
      httpStatus: code,
      finalUrl,
      note: res.error || res.blockedReason || `HTTP ${code ?? 'ERR'}`,
    };
  }
  return {
    url: rawUrl,
    status: 'OK',
    httpStatus: code,
    finalUrl,
    note: `HTTP ${code}`,
  };
}

async function runPool<T, R>(items: T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let idx = 0;
  const workers = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (idx < items.length) {
      const current = idx++;
      results[current] = await fn(items[current]);
    }
  });
  await Promise.all(workers);
  return results;
}

function collectNonExcerptLongDashes(guide: Guide): Array<{ loc: string; count: number }> {
  const hits: Array<{ loc: string; count: number }> = [];
  const check = (val: string | null | undefined, loc: string) => {
    if (!val) return;
    const m = val.match(/[\u2014\u2013]/g);
    if (m && m.length > 0) hits.push({ loc, count: m.length });
  };

  for (const s of guide.steps) {
    check(s.title, `steps[${s.number}].title`);
    check(s.notes, `steps[${s.number}].notes`);
    check(s.doneWhen, `steps[${s.number}].doneWhen`);
    check(s.ownerProof, `steps[${s.number}].ownerProof`);
  }
  for (const g of guide.gotchas) {
    check(g.symptom, `gotchas.${g.id}.symptom`);
    check(g.workaround, `gotchas.${g.id}.workaround`);
    check(g.escalationPath, `gotchas.${g.id}.escalationPath`);
  }
  for (const d of guide.drafts) {
    check(d.title, `drafts.${d.id}.title`);
    check(d.content, `drafts.${d.id}.content`);
    check(d.note, `drafts.${d.id}.note`);
  }
  check(guide.verdictCard.summary, 'verdictCard.summary');
  check(guide.verdictCard.biggestBlocker, 'verdictCard.biggestBlocker');
  check(guide.verdictCard.nextAction, 'verdictCard.nextAction');
  return hits;
}

async function main() {
  console.log('Fetching guides from Supabase...');
  const { data: rows, error } = await supabase
    .from('guides')
    .select('slug, label, domain, guide_json')
    .order('slug', { ascending: true });

  if (error || !rows) {
    console.error('Supabase fetch failed:', error?.message);
    process.exit(1);
  }

  console.log(`Loaded ${rows.length} guides. Collecting unique URLs...`);
  const uniqueUrls = new Set<string>();
  const guides: Array<{ slug: string; label: string; guide: Guide }> = [];

  for (const row of rows) {
    const g = row.guide_json as Guide;
    if (!g || !g.verdictCard) continue;
    guides.push({ slug: String(row.slug), label: String(row.label), guide: g });
    if (g.verdictCard.developerPortalUrl) uniqueUrls.add(g.verdictCard.developerPortalUrl);
    for (const s of g.steps ?? []) {
      if (s.consoleUrl) uniqueUrls.add(s.consoleUrl);
    }
    for (const src of g.sources ?? []) {
      if (src.url) uniqueUrls.add(src.url);
    }
  }

  const urlList = Array.from(uniqueUrls);
  console.log(`Checking ${urlList.length} unique URLs via SSRF-safe safeFetch (concurrency=10)...`);
  const checked = await runPool(urlList, 10, async (u) => {
    const r = await checkUrl(u);
    return r;
  });

  const urlMap = new Map<string, UrlCheckResult>();
  const statusTotals: Record<UrlStatus, number> = {
    OK: 0,
    AUTH_WALL: 0,
    RATE_LIMITED: 0,
    EXPECTED_PROBE: 0,
    BROKEN: 0,
    PLACEHOLDER: 0,
    INVALID: 0,
  };
  for (const r of checked) {
    urlMap.set(r.url, r);
    statusTotals[r.status] += 1;
  }

  const audits: GuideAudit[] = [];

  for (const { slug, label, guide } of guides) {
    const flags: GuideFlag[] = [];
    const checkedForGuide = new Set<string>();

    // 1. URL checks (consoleUrls, developerPortalUrl, sources)
    const addUrlFlag = (rawUrl: string, loc: string, isOfficialSource = false) => {
      checkedForGuide.add(rawUrl);
      const res = urlMap.get(rawUrl);
      if (res) {
        if (res.status === 'BROKEN' || res.status === 'INVALID') {
          flags.push({
            kind: 'BROKEN_URL',
            severity: loc.includes('consoleUrl') ? 'high' : 'medium',
            location: loc,
            detail: `${rawUrl} -> ${res.note}`,
          });
        } else if (res.status === 'PLACEHOLDER') {
          flags.push({
            kind: 'PLACEHOLDER_URL',
            severity: 'high',
            location: loc,
            detail: `${rawUrl} (${res.note})`,
          });
        }
      }
      if (isOfficialSource) {
        try {
          const host = new URL(rawUrl).hostname;
          const isOwnDomain =
            slug === 'reddit' && /(?:^|\.)reddit\.com$/i.test(host);
          if (THIRD_PARTY_HOST_RE.test(host) && !isOwnDomain) {
            flags.push({
              kind: 'THIRD_PARTY_AS_OFFICIAL',
              severity: 'high',
              location: loc,
              detail: `Source tagged official points to third-party host ${host}: ${rawUrl}`,
            });
          }
        } catch {
          // already flagged as invalid
        }
      }
    };

    if (guide.verdictCard.developerPortalUrl) {
      addUrlFlag(guide.verdictCard.developerPortalUrl, 'verdictCard.developerPortalUrl');
    }
    for (const s of guide.steps ?? []) {
      if (s.consoleUrl) addUrlFlag(s.consoleUrl, `steps[${s.number}].consoleUrl`);
    }
    for (const src of guide.sources ?? []) {
      if (src.url) addUrlFlag(src.url, `sources(${src.type})`, src.type === 'official');
    }

    // 2. 2026 Freshness & Stale-Knowledge Detector
    const fullText = [
      guide.verdictCard.summary,
      guide.verdictCard.biggestBlocker,
      ...guide.steps.map((s) => `${s.title} ${s.notes ?? ''} ${s.doneWhen}`),
      ...guide.gotchas.map((g) => `${g.symptom} ${g.workaround} ${g.escalationPath}`),
      ...guide.drafts.map((d) => `${d.title} ${d.content}`),
    ].join('\n');

    if (GOOGLE_SLUGS.has(slug)) {
      if (/oauth consent screen/i.test(fullText) && !/google auth platform/i.test(fullText)) {
        flags.push({
          kind: 'STALE_2026',
          severity: 'high',
          location: 'google_menu',
          detail: 'Mentions old "OAuth Consent Screen" without noting newer Google Auth Platform navigation.',
        });
      }
      if (/\bcasa\s+tier\s*[123]\b/i.test(fullText) && !/\bAL[12]\b/.test(fullText)) {
        flags.push({
          kind: 'STALE_2026',
          severity: 'high',
          location: 'google_casa',
          detail: 'Uses legacy CASA Tier 1/2/3 naming instead of CASA v2.1.1 (AL1 / AL2).',
        });
      }
      if (/oauth2\/production-readiness/i.test(fullText)) {
        flags.push({
          kind: 'STALE_2026',
          severity: 'high',
          location: 'google_url',
          detail: 'References retired /oauth2/production-readiness path (404).',
        });
      }
    }

    if (slug === 'slack' && /\bclassic\s+(?:slack\s+)?apps?\b/i.test(fullText) && !/deprecated|legacy|do not use/i.test(fullText)) {
      flags.push({
        kind: 'STALE_2026',
        severity: 'high',
        location: 'slack_classic',
        detail: 'References Classic Slack Apps without noting deprecation.',
      });
    }

    if (slug === 'github' && !/github app/i.test(fullText)) {
      flags.push({
        kind: 'STALE_2026',
        severity: 'medium',
        location: 'github_app_nuance',
        detail: 'Does not distinguish OAuth Apps from GitHub Apps.',
      });
    }

    if ((slug === 'x' || slug === 'twitter') && /v1\.1/i.test(fullText) && !/pkce/i.test(fullText)) {
      flags.push({
        kind: 'STALE_2026',
        severity: 'high',
        location: 'x_pkce',
        detail: 'References X API v1.1 without noting OAuth 2.0 PKCE.',
      });
    }

    if (
      (slug === 'meta' || slug === 'instagram' || slug === 'facebook' || slug === 'linkedin') &&
      guide.verdictCard.difficulty === 'Easy' &&
      !guide.verificationLedger.stats.partial
    ) {
      flags.push({
        kind: 'STALE_2026',
        severity: 'high',
        location: 'gated_social_tier',
        detail: `Social/partner-gated provider labeled Easy without review/approval gate nuance.`,
      });
    }

    if (
      (slug === 'postmark' || slug === 'sendgrid') &&
      guide.verdictCard.authType !== 'api_key_only' &&
      /register.*oauth app/i.test(fullText)
    ) {
      flags.push({
        kind: 'STALE_2026',
        severity: 'high',
        location: 'non_oauth_check',
        detail: `Typically API-key-only provider labeled ${guide.verdictCard.authType} with OAuth registration text.`,
      });
    }

    // 3. Step Actionability & Readability Checks
    for (const s of guide.steps ?? []) {
      const combined = `${s.title} ${s.notes ?? ''}`;
      if (VAGUE_PHRASE_RE.test(combined) && (s.exactInputs?.length ?? 0) === 0) {
        flags.push({
          kind: 'VAGUE_STEP',
          severity: 'medium',
          location: `steps[${s.number}]`,
          detail: `Generic wording without exactInputs: "${s.title}"`,
        });
      }
      if (!s.doneWhen || s.doneWhen.trim().length < 12 || /^done\.?$/i.test(s.doneWhen.trim())) {
        flags.push({
          kind: 'MISSING_DONE_WHEN',
          severity: 'medium',
          location: `steps[${s.number}].doneWhen`,
          detail: `Missing concrete completion check: "${s.doneWhen ?? ''}"`,
        });
      }
      const words = countWords(`${s.title} ${s.notes ?? ''} ${s.doneWhen ?? ''}`);
      if (words > 60) {
        flags.push({
          kind: 'WALL_OF_TEXT',
          severity: 'low',
          location: `steps[${s.number}]`,
          detail: `${words} words in step text (>60 word readability threshold)`,
        });
      }
      if (s.owner === 'AGENT_DONE' && (!s.ownerProof || s.ownerProof.trim().length < 10)) {
        flags.push({
          kind: 'UNPROVEN_AGENT_DONE',
          severity: 'high',
          location: `steps[${s.number}].ownerProof`,
          detail: 'Marked AGENT_DONE without execution/probe log proof.',
        });
      }
      if (
        (!s.claimIds || s.claimIds.length === 0) &&
        /\b(?:days?|weeks?|hours?|limit|rate|review|approval|fee|\$|cost|expiry|expires|cap|quota)\b/i.test(
          combined
        )
      ) {
        flags.push({
          kind: 'UNCITED_STEP',
          severity: 'medium',
          location: `steps[${s.number}].claimIds`,
          detail: `Mentions requirement/limit/timeline with zero linked claimIds: "${s.title}"`,
        });
      }
    }

    // 4. Long-dash scan (non-excerpt fields)
    const dashHits = collectNonExcerptLongDashes(guide);
    let longDashCount = 0;
    for (const h of dashHits) {
      longDashCount += h.count;
      flags.push({
        kind: 'LONG_DASH',
        severity: 'low',
        location: h.loc,
        detail: `${h.count} Unicode em/en-dash character(s)`,
      });
    }

    const brokenUrls = flags.filter((f) => f.kind === 'BROKEN_URL' || f.kind === 'PLACEHOLDER_URL').length;
    const authWalls = Array.from(checkedForGuide).filter(
      (u) => urlMap.get(u)?.status === 'AUTH_WALL'
    ).length;
    const staleFlags = flags.filter((f) => f.kind === 'STALE_2026').length;
    const vagueSteps = flags.filter((f) => f.kind === 'VAGUE_STEP' || f.kind === 'MISSING_DONE_WHEN').length;
    const wallOfTextSteps = flags.filter((f) => f.kind === 'WALL_OF_TEXT').length;
    const uncitedSteps = flags.filter((f) => f.kind === 'UNCITED_STEP').length;
    const unprovenAgentDone = flags.filter((f) => f.kind === 'UNPROVEN_AGENT_DONE').length;

    const weightedScore =
      brokenUrls * 5 +
      staleFlags * 5 +
      unprovenAgentDone * 6 +
      flags.filter((f) => f.kind === 'THIRD_PARTY_AS_OFFICIAL').length * 4 +
      vagueSteps * 2 +
      uncitedSteps * 2 +
      wallOfTextSteps * 1 +
      (guide.verificationLedger.stats.partial ? 3 : 0);

    audits.push({
      slug,
      appName: guide.appName,
      label,
      authType: guide.verdictCard.authType,
      difficulty: guide.verdictCard.difficulty ?? 'Not rated',
      partial: Boolean(guide.verificationLedger.stats.partial),
      stepsCount: guide.steps.length,
      urlsChecked: checkedForGuide.size,
      brokenUrls,
      authWalls,
      staleFlags,
      vagueSteps,
      wallOfTextSteps,
      uncitedSteps,
      unprovenAgentDone,
      longDashCount,
      totalFlags: flags.length,
      weightedScore,
      flags,
    });
  }

  audits.sort((a, b) => b.weightedScore - a.weightedScore || b.totalFlags - a.totalFlags);

  const summary = {
    auditedAt: new Date().toISOString(),
    totalGuidesAudited: audits.length,
    uniqueUrlsChecked: urlList.length,
    urlStatusTotals: statusTotals,
    guidesWithBrokenUrls: audits.filter((a) => a.brokenUrls > 0).length,
    totalBrokenUrlFlags: audits.reduce((s, a) => s + a.brokenUrls, 0),
    totalThirdPartyAsOfficial: audits.reduce(
      (s, a) => s + a.flags.filter((f) => f.kind === 'THIRD_PARTY_AS_OFFICIAL').length,
      0
    ),
    totalStale2026Flags: audits.reduce((s, a) => s + a.staleFlags, 0),
    totalVagueOrMissingDoneWhen: audits.reduce((s, a) => s + a.vagueSteps, 0),
    totalWallOfTextSteps: audits.reduce((s, a) => s + a.wallOfTextSteps, 0),
    totalUncitedSteps: audits.reduce((s, a) => s + a.uncitedSteps, 0),
    totalUnprovenAgentDone: audits.reduce((s, a) => s + a.unprovenAgentDone, 0),
    totalNonExcerptLongDashes: audits.reduce((s, a) => s + a.longDashCount, 0),
    partialGuidesCount: audits.filter((a) => a.partial).length,
  };

  const outPath = path.join(process.cwd(), 'data', 'steps-audit-report.json');
  fs.writeFileSync(
    outPath,
    JSON.stringify({ summary, urlChecks: checked, guides: audits }, null, 2),
    'utf8'
  );

  console.log('\n=== STEPS AUDIT SUMMARY ===');
  console.log(JSON.stringify(summary, null, 2));
  console.log('\n=== TOP 20 GUIDES NEEDING FIXES ===');
  console.log(
    'slug'.padEnd(20) +
      'score'.padEnd(7) +
      'broken'.padEnd(8) +
      'stale'.padEnd(7) +
      'vague'.padEnd(7) +
      'wall'.padEnd(6) +
      'uncited'.padEnd(9) +
      'dashes'.padEnd(8) +
      'partial'
  );
  for (const a of audits.slice(0, 20)) {
    console.log(
      a.slug.padEnd(20) +
        String(a.weightedScore).padEnd(7) +
        String(a.brokenUrls).padEnd(8) +
        String(a.staleFlags).padEnd(7) +
        String(a.vagueSteps).padEnd(7) +
        String(a.wallOfTextSteps).padEnd(6) +
        String(a.uncitedSteps).padEnd(9) +
        String(a.longDashCount).padEnd(8) +
        (a.partial ? 'YES' : 'no')
    );
  }
  console.log(`\nSaved full report to ${outPath}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
