import fs from 'node:fs';
import path from 'node:path';
import { createClient } from '@supabase/supabase-js';
import { runPipeline } from '../src/lib/pipeline/orchestrator';
import { checkComposio, probeOAuth } from '../src/lib/probes';
import { safeFetch } from '../src/lib/security/ssrf';
import { redactSecrets } from '../src/lib/security/redact';
import {
  DEFAULT_USE_CASE,
  GuideSchema,
  SeedAppSchema,
  type AmbiguityCandidate,
  type Guide,
  type SeedApp,
} from '../src/lib/schema';

// ---------------------------------------------------------------------------
// Load .env.local without printing any secret values
// ---------------------------------------------------------------------------
function loadEnvLocal(): void {
  const envPath = path.join(process.cwd(), '.env.local');
  if (!fs.existsSync(envPath)) return;
  const content = fs.readFileSync(envPath, 'utf8');
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

loadEnvLocal();

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || '';
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '';
const GEMINI_API_KEY = process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim() || '';
const GROQ_API_KEY = process.env.GROQ_API_KEY?.trim() || '';

if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
  console.error('Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY in .env.local');
  process.exit(1);
}
if (!GEMINI_API_KEY || !GROQ_API_KEY) {
  console.error('Missing GEMINI_API_KEY or GROQ_API_KEY in .env.local');
  process.exit(1);
}

// ---------------------------------------------------------------------------
// CLI Flag Parsing
// ---------------------------------------------------------------------------
interface CliArgs {
  dryRun: boolean;
  resume: boolean;
  concurrency: number;
  limit: number | null;
  offset: number;
  retryFailed: boolean;
  retryPartial: boolean;
  slug: string | null;
}

function parseArgs(argv: string[]): CliArgs {
  let dryRun = false;
  let resume = true;
  let concurrency = 2;
  let limit: number | null = null;
  let offset = 0;
  let retryFailed = false;
  let retryPartial = false;
  let slug: string | null = null;

  for (const arg of argv) {
    if (arg === '--dry-run') dryRun = true;
    else if (arg === '--no-resume') resume = false;
    else if (arg === '--resume') resume = true;
    else if (arg === '--retry-failed') retryFailed = true;
    else if (arg === '--retry-partial') retryPartial = true;
    else if (arg.startsWith('--concurrency=')) {
      const n = Number.parseInt(arg.slice('--concurrency='.length), 10);
      if (Number.isFinite(n) && n >= 1 && n <= 4) concurrency = n;
    } else if (arg.startsWith('--limit=')) {
      const n = Number.parseInt(arg.slice('--limit='.length), 10);
      if (Number.isFinite(n) && n > 0) limit = n;
    } else if (arg.startsWith('--offset=')) {
      const n = Number.parseInt(arg.slice('--offset='.length), 10);
      if (Number.isFinite(n) && n >= 0) offset = n;
    } else if (arg.startsWith('--slug=')) {
      slug = arg.slice('--slug='.length).trim().toLowerCase() || null;
    }
  }

  return { dryRun, resume, concurrency, limit, offset, retryFailed, retryPartial, slug };
}

// ---------------------------------------------------------------------------
// Report Types & Persistence (data/batch-report.json)
// ---------------------------------------------------------------------------
type BatchStatus = 'completed' | 'partial' | 'non_oauth' | 'failed';

interface BatchAppRecord {
  slug: string;
  name: string;
  status: BatchStatus;
  authType: string;
  difficulty: string;
  providerUsed: 'gemini' | 'groq' | 'mixed' | 'none';
  fallbackUsed: boolean;
  elapsedMs: number;
  claimsExtracted: number;
  claimsVerified: number;
  claimsDowngraded: number;
  claimsDropped: number;
  pagesRead: number;
  pagesBlocked: number;
  probesRun: number;
  inputTokens: number;
  outputTokens: number;
  error: string | null;
  updatedAt: string;
}

interface BatchReport {
  updatedAt: string;
  summary: {
    totalRecorded: number;
    completed: number;
    partial: number;
    non_oauth: number;
    failed: number;
    avgLatencyMs: number;
    geminiOnlyCount: number;
    groqOnlyCount: number;
    mixedCount: number;
    fallbackUsedCount: number;
    totalClaimsExtracted: number;
    totalClaimsVerified: number;
    totalClaimsDowngraded: number;
    totalClaimsDropped: number;
  };
  records: Record<string, BatchAppRecord>;
}

const REPORT_PATH = path.join(process.cwd(), 'data', 'batch-report.json');

function loadReport(): BatchReport {
  if (fs.existsSync(REPORT_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(REPORT_PATH, 'utf8')) as BatchReport;
      if (parsed && typeof parsed.records === 'object') {
        return parsed;
      }
    } catch {
      // fall through to fresh report
    }
  }
  return {
    updatedAt: new Date().toISOString(),
    summary: {
      totalRecorded: 0,
      completed: 0,
      partial: 0,
      non_oauth: 0,
      failed: 0,
      avgLatencyMs: 0,
      geminiOnlyCount: 0,
      groqOnlyCount: 0,
      mixedCount: 0,
      fallbackUsedCount: 0,
      totalClaimsExtracted: 0,
      totalClaimsVerified: 0,
      totalClaimsDowngraded: 0,
      totalClaimsDropped: 0,
    },
    records: {},
  };
}

function saveReport(report: BatchReport): void {
  const vals = Object.values(report.records);
  const completed = vals.filter((r) => r.status === 'completed').length;
  const partial = vals.filter((r) => r.status === 'partial').length;
  const nonOauth = vals.filter((r) => r.status === 'non_oauth').length;
  const failed = vals.filter((r) => r.status === 'failed').length;
  const avgLatencyMs =
    vals.length > 0 ? Math.round(vals.reduce((sum, r) => sum + r.elapsedMs, 0) / vals.length) : 0;

  report.updatedAt = new Date().toISOString();
  report.summary = {
    totalRecorded: vals.length,
    completed,
    partial,
    non_oauth: nonOauth,
    failed,
    avgLatencyMs,
    geminiOnlyCount: vals.filter((r) => r.providerUsed === 'gemini').length,
    groqOnlyCount: vals.filter((r) => r.providerUsed === 'groq').length,
    mixedCount: vals.filter((r) => r.providerUsed === 'mixed').length,
    fallbackUsedCount: vals.filter((r) => r.fallbackUsed).length,
    totalClaimsExtracted: vals.reduce((sum, r) => sum + r.claimsExtracted, 0),
    totalClaimsVerified: vals.reduce((sum, r) => sum + r.claimsVerified, 0),
    totalClaimsDowngraded: vals.reduce((sum, r) => sum + r.claimsDowngraded, 0),
    totalClaimsDropped: vals.reduce((sum, r) => sum + r.claimsDropped, 0),
  };

  fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
  const tmpPath = `${REPORT_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(report, null, 2), 'utf8');
  fs.renameSync(tmpPath, REPORT_PATH);
}

// ---------------------------------------------------------------------------
// Direct Supabase Admin Client (server-only CLI, avoids `server-only` import)
// ---------------------------------------------------------------------------
const supabase = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
});

async function fetchExistingGuideSlugs(): Promise<Set<string>> {
  const existing = new Set<string>();
  const { data, error } = await supabase.from('guides').select('slug');
  if (error) {
    throw new Error(`Failed reading existing Supabase guides: ${redactSecrets(error.message)}`);
  }
  for (const row of data ?? []) {
    if (row && typeof row.slug === 'string') {
      existing.add(row.slug);
    }
  }
  return existing;
}

function extractDomainFromGuide(guide: Guide, fallbackWebsite?: string): string | null {
  const raw = guide.verdictCard.canonicalUrl || guide.verdictCard.developerPortalUrl || fallbackWebsite;
  if (!raw) return null;
  try {
    return new URL(raw).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

async function persistGuideToSupabase(guide: Guide, seed: SeedApp): Promise<void> {
  // Force honest batch label: never mark batch-generated guides as human_reviewed
  const normalized: Guide = GuideSchema.parse({
    ...guide,
    slug: seed.slug,
    provenance: 'agent_generated',
  });

  const { error } = await supabase.from('guides').upsert(
    {
      slug: seed.slug,
      domain: extractDomainFromGuide(normalized, seed.website),
      use_case: normalized.useCaseKey,
      guide_json: normalized,
      label: 'agent_generated',
    },
    { onConflict: 'slug' }
  );
  if (error) {
    throw new Error(`Supabase upsert failed (${seed.slug}): ${redactSecrets(error.message)}`);
  }
}

async function recordJobRun(run: {
  id: string;
  slug: string;
  query: string;
  useCaseKey: string;
  status: 'completed' | 'partial' | 'failed' | 'short_circuited';
  durationMs?: number;
  inputTokens?: number;
  outputTokens?: number;
  estimatedCostUsd?: number | null;
  errorMessage?: string | null;
}): Promise<void> {
  try {
    await supabase.from('jobs').upsert(
      {
        id: run.id,
        input: run.query,
        use_case: run.useCaseKey,
        status: run.status === 'short_circuited' ? 'completed' : run.status,
        stage: 'publish',
        partial_json: {
          source: 'batch_cli',
          durationMs: run.durationMs ?? null,
          inputTokens: run.inputTokens ?? null,
          outputTokens: run.outputTokens ?? null,
          estimatedCostUsd: run.estimatedCostUsd ?? null,
        },
        guide_slug: run.slug,
        error: run.errorMessage ? redactSecrets(run.errorMessage) : null,
      },
      { onConflict: 'id' }
    );
  } catch {
    // Telemetry must never halt batch progress
  }
}

function loadSeedApps(): SeedApp[] {
  const seedPath = path.join(process.cwd(), 'data', 'seed-apps.json');
  const raw = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
  if (!Array.isArray(raw)) {
    throw new Error('data/seed-apps.json must be an array');
  }
  return raw.map((item) => SeedAppSchema.parse(item));
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jitterDelayMs(concurrency: number): number {
  return concurrency === 1
    ? 4000 + Math.floor(Math.random() * 1200) // 4s-5.2s safe spacing for Groq TPM limits
    : 2000 + Math.floor(Math.random() * 2000); // 2s-4s
}

function detectProvider(modelUsed: string | null, fallbackUsed: boolean): 'gemini' | 'groq' | 'mixed' | 'none' {
  if (!modelUsed) return 'none';
  const hasGemini = /gemini/i.test(modelUsed);
  const hasGroq = /gpt-oss|llama|mixtral|gemma|groq/i.test(modelUsed) || fallbackUsed;
  if (hasGemini && hasGroq && fallbackUsed) return 'mixed';
  if (hasGemini && !fallbackUsed) return 'gemini';
  if (hasGroq && !hasGemini) return 'groq';
  return hasGemini ? 'gemini' : hasGroq ? 'groq' : 'none';
}

function isDualProviderThrottle(errMsg: string): boolean {
  return /\b429\b|quota|RESOURCE_EXHAUSTED|rate.?limit/i.test(errMsg);
}

// ---------------------------------------------------------------------------
// Single App Execution (reuses exact real pipeline + auto-disambiguates)
// ---------------------------------------------------------------------------
async function processOneApp(seed: SeedApp): Promise<BatchAppRecord> {
  const t0 = Date.now();
  let lastError: string | null = null;
  let ambigCandidates: AmbiguityCandidate[] = [];
  let savedGuide: Guide | null = null;
  let droppedClaims = 0;

  const makeDeps = () => ({
    safeFetch,
    probeOAuth: (r: Parameters<typeof probeOAuth>[0], s?: AbortSignal) => probeOAuth(r, s, safeFetch),
    checkComposio: (n: string, sl: string, s?: AbortSignal) => checkComposio(n, sl, s, safeFetch),
    saveGuide: async (g: Guide) => {
      savedGuide = g;
      await persistGuideToSupabase(g, seed);
    },
    recordGuideRun: async (run: Parameters<typeof recordJobRun>[0]) => {
      await recordJobRun({ ...run, slug: seed.slug });
    },
  });

  // Always enforce 45s per-app budget
  process.env.PIPELINE_MAX_DURATION_MS = '45000';

  try {
    let guide = await runPipeline({
      query: seed.name,
      slug: seed.slug,
      useCase: DEFAULT_USE_CASE,
      refresh: true,
      emit: (ev) => {
        if (ev.type === 'ambiguity') {
          ambigCandidates = ev.candidates;
        } else if (ev.type === 'claim_verified') {
          droppedClaims = ev.dropped;
        } else if (ev.type === 'error' && !ev.recoverable) {
          lastError = redactSecrets(ev.message);
        }
      },
      deps: makeDeps(),
    });

    // If ambiguous, automatically pick primary developer surface matching seed domain and record others
    if (!guide && ambigCandidates.length > 0) {
      let seedHost = '';
      try {
        seedHost = new URL(seed.website).hostname.replace(/^www\./, '').toLowerCase();
      } catch {
        seedHost = '';
      }
      const primary =
        ambigCandidates.find((c) => seedHost && c.officialDomain.toLowerCase().includes(seedHost)) ??
        ambigCandidates[0];
      const others = ambigCandidates.filter((c) => c.slug !== primary.slug).map((c) => `${c.name} (${c.officialDomain})`);

      guide = await runPipeline({
        query: primary.name,
        slug: seed.slug,
        selectedCandidate: { ...primary, slug: seed.slug },
        useCase: DEFAULT_USE_CASE,
        refresh: true,
        emit: (ev) => {
          if (ev.type === 'claim_verified') droppedClaims = ev.dropped;
          else if (ev.type === 'error' && !ev.recoverable) lastError = redactSecrets(ev.message);
        },
        deps: makeDeps(),
      });

      if (guide && others.length > 0) {
        guide.verificationLedger.openQuestions.push(
          `Disambiguated batch run picked "${primary.name}" (${primary.officialDomain}). Other surfaces detected: ${others.join('; ')}.`
        );
        await persistGuideToSupabase(guide, seed);
      }
    }

    const finalGuide = guide ?? savedGuide;
    const elapsedMs = Date.now() - t0;

    if (!finalGuide) {
      return {
        slug: seed.slug,
        name: seed.name,
        status: 'failed',
        authType: 'unknown',
        difficulty: 'Gated',
        providerUsed: 'none',
        fallbackUsed: false,
        elapsedMs,
        claimsExtracted: 0,
        claimsVerified: 0,
        claimsDowngraded: 0,
        claimsDropped: droppedClaims,
        pagesRead: 0,
        pagesBlocked: 0,
        probesRun: 0,
        inputTokens: 0,
        outputTokens: 0,
        error: lastError ?? 'Pipeline returned no guide',
        updatedAt: new Date().toISOString(),
      };
    }

    const st = finalGuide.verificationLedger.stats;
    const isNonOAuth =
      finalGuide.verdictCard.shortCircuited ||
      finalGuide.verdictCard.authType === 'api_key_only' ||
      finalGuide.verdictCard.authType === 'no_public_api';

    const status: BatchStatus = isNonOAuth
      ? 'non_oauth'
      : st.partial
        ? 'partial'
        : 'completed';

    return {
      slug: seed.slug,
      name: seed.name,
      status,
      authType: finalGuide.verdictCard.authType,
      difficulty: finalGuide.verdictCard.difficulty ?? 'Not rated',
      providerUsed: detectProvider(st.modelUsed, Boolean(st.fallbackUsed)),
      fallbackUsed: Boolean(st.fallbackUsed),
      elapsedMs,
      claimsExtracted: st.claimsExtracted,
      claimsVerified: st.excerptsVerified,
      claimsDowngraded: st.judgeDowngraded + st.excerptsFailed,
      claimsDropped: droppedClaims,
      pagesRead: st.pagesRead,
      pagesBlocked: st.pagesBlocked,
      probesRun: st.probesRun,
      inputTokens: st.inputTokens,
      outputTokens: st.outputTokens,
      error: st.partialReasons.length > 0 ? redactSecrets(st.partialReasons.join(' | ')).slice(0, 260) : null,
      updatedAt: new Date().toISOString(),
    };
  } catch (err) {
    return {
      slug: seed.slug,
      name: seed.name,
      status: 'failed',
      authType: 'unknown',
      difficulty: 'Gated',
      providerUsed: 'none',
      fallbackUsed: false,
      elapsedMs: Date.now() - t0,
      claimsExtracted: 0,
      claimsVerified: 0,
      claimsDowngraded: 0,
      claimsDropped: droppedClaims,
      pagesRead: 0,
      pagesBlocked: 0,
      probesRun: 0,
      inputTokens: 0,
      outputTokens: 0,
      error: redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 260),
      updatedAt: new Date().toISOString(),
    };
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const seeds = loadSeedApps();
  const report = loadReport();
  const existingSlugs = await fetchExistingGuideSlugs();

  let queue: SeedApp[];
  if (args.slug) {
    const match = seeds.find((s) => s.slug === args.slug);
    if (!match) {
      console.error(`Slug "${args.slug}" not found in data/seed-apps.json`);
      process.exit(1);
    }
    queue = [match];
  } else if (args.retryFailed || args.retryPartial) {
    const allowed = new Set(args.retryPartial ? ['failed', 'partial'] : ['failed']);
    const targetSlugs = new Set(
      Object.values(report.records)
        .filter((r) => allowed.has(r.status))
        .map((r) => r.slug)
    );
    queue = seeds.filter((s) => targetSlugs.has(s.slug));
  } else {
    queue = args.resume ? seeds.filter((s) => !existingSlugs.has(s.slug)) : [...seeds];
  }

  if (args.offset > 0) queue = queue.slice(args.offset);
  if (args.limit !== null) queue = queue.slice(0, args.limit);

  console.log(
    `[batch:guides] seed=${seeds.length} | existing_in_supabase=${existingSlugs.size} | queued=${queue.length} | concurrency=${args.concurrency} | resume=${args.resume} | retryFailed=${args.retryFailed}`
  );

  if (args.dryRun) {
    console.log(`[dry-run] Remaining slugs (${queue.length}):`);
    for (let i = 0; i < queue.length; i += 1) {
      console.log(`  ${String(i + 1).padStart(2, ' ')}. ${queue[i].slug} (${queue[i].name}: ${queue[i].category})`);
    }
    return;
  }

  if (queue.length === 0) {
    console.log('[batch:guides] Nothing to process.');
    return;
  }

  let nextIdx = 0;
  let completedCount = 0;
  let consecutiveDualThrottles = 0;
  let stopRequested = false;

  const backoffScheduleMs = [15_000, 30_000, 60_000];

  const worker = async () => {
    while (!stopRequested) {
      const idx = nextIdx;
      nextIdx += 1;
      if (idx >= queue.length) return;

      const seed = queue[idx];
      const rec = await processOneApp(seed);
      completedCount += 1;

      report.records[seed.slug] = rec;
      saveReport(report);

      const fallbackTag = rec.fallbackUsed ? ' (fallback used)' : ' (0 fallbacks)';
      const errSuffix = rec.error && rec.status === 'failed' ? ` | err: ${rec.error.slice(0, 80)}` : '';
      console.log(
        `[${completedCount}/${queue.length}] ${rec.slug} -> ${rec.status} | ${rec.authType} | ${rec.difficulty} | ${rec.providerUsed}${fallbackTag} | verified ${rec.claimsVerified}/${rec.claimsExtracted} | ${(rec.elapsedMs / 1000).toFixed(1)}s${errSuffix}`
      );

      if ((rec.status === 'failed' || rec.status === 'partial') && rec.error && isDualProviderThrottle(rec.error)) {
        consecutiveDualThrottles += 1;
        if (consecutiveDualThrottles >= 3) {
          console.error(
            `[batch:guides] Stopping gracefully after 3 consecutive dual-provider throttle failures. Progress saved in Supabase and data/batch-report.json.`
          );
          stopRequested = true;
          return;
        }
        const pauseMs = backoffScheduleMs[consecutiveDualThrottles - 1] ?? 60_000;
        console.warn(`[batch:guides] Dual-provider throttle detected. Backing off ${pauseMs / 1000}s...`);
        await sleep(pauseMs);
      } else {
        consecutiveDualThrottles = 0;
        if (nextIdx < queue.length && !stopRequested) {
          await sleep(jitterDelayMs(args.concurrency));
        }
      }
    }
  };

  const workers = Array.from({ length: Math.min(args.concurrency, queue.length) }, () => worker());
  await Promise.all(workers);

  console.log('[batch:guides] Summary:', JSON.stringify(report.summary));
}

main().catch((err) => {
  console.error('[batch:guides] Fatal:', redactSecrets(err instanceof Error ? err.message : String(err)));
  process.exit(1);
});
