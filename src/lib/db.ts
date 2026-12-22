import 'server-only';
import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js';
import fs from 'node:fs';
import path from 'node:path';
import {
  GuideSchema,
  SeedAppSchema,
  type Guide,
  type GuideProvenance,
  type SeedApp,
  type SSEEvent,
} from './schema';
import { redactSecrets } from './security/redact';
import { stripLongDashesDeep } from './utils';

export type DbLabel = 'human_reviewed' | 'agent_generated';
export type JobStatus = 'running' | 'needs_disambiguation' | 'completed' | 'partial' | 'failed';

export interface JobRecord {
  id: string;
  input: string;
  use_case: string;
  status: JobStatus;
  stage: string;
  events_json: SSEEvent[];
  partial_json: unknown | null;
  guide_slug: string | null;
  error: string | null;
  created_at?: string;
  updated_at?: string;
}

// ---------------------------------------------------------------------------
// Supabase Postgres Client (authoritative store: server-only service_role)
// ---------------------------------------------------------------------------
let _supabaseAdmin: SupabaseClient | null = null;
let _supabaseKeyFingerprint: string | null = null;

export function getSupabaseUrl(): string {
  return process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || '';
}

export function isSupabaseConfigured(): boolean {
  return Boolean(getSupabaseUrl() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim());
}

export function getSupabaseAdmin(): SupabaseClient | null {
  const url = getSupabaseUrl();
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '';
  if (!url || !serviceKey) return null;

  const fingerprint = `${url}:${serviceKey.length}`;
  if (!_supabaseAdmin || _supabaseKeyFingerprint !== fingerprint) {
    _supabaseAdmin = createSupabaseClient(url, serviceKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
    });
    _supabaseKeyFingerprint = fingerprint;
  }
  return _supabaseAdmin;
}

function toDbLabel(provenance: GuideProvenance): DbLabel {
  return provenance === 'human_verified' ? 'human_reviewed' : 'agent_generated';
}

function fromDbLabel(label: string): GuideProvenance {
  return label === 'human_reviewed' ? 'human_verified' : 'agent_generated';
}

function extractDomain(guide: Guide): string | null {
  const raw = guide.verdictCard.canonicalUrl || guide.verdictCard.developerPortalUrl;
  if (!raw) return null;
  try {
    return new URL(raw).hostname.replace(/^www\./, '');
  } catch {
    return null;
  }
}

export async function ensureDbReady(): Promise<void> {
  const health = await checkSupabaseHealth();
  if (health.status !== 'ok') {
    throw new Error(`Supabase unavailable: ${health.status}`);
  }
}

export async function checkSupabaseHealth(): Promise<{
  status: string;
  configured: boolean;
  tables?: Record<string, string>;
}> {
  const url = getSupabaseUrl();
  const hasServiceKey = Boolean(process.env.SUPABASE_SERVICE_ROLE_KEY?.trim());
  if (!url) {
    return { status: 'not_configured: missing NEXT_PUBLIC_SUPABASE_URL', configured: false };
  }
  if (!hasServiceKey) {
    return {
      status: 'not_configured: missing SUPABASE_SERVICE_ROLE_KEY (add in .env.local)',
      configured: false,
    };
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return { status: 'client_init_failed', configured: false };
  }

  const tableChecks: Record<string, string> = {};
  const tables = ['guides', 'jobs', 'usage_limits'] as const;

  for (const table of tables) {
    const col = table === 'usage_limits' ? 'date_key' : 'id';
    const { error } = await supabase.from(table).select(col, { head: true, count: 'exact' }).limit(1);
    if (error) {
      tableChecks[table] = redactSecrets(`${error.code ?? 'error'}: ${error.message}`).slice(0, 140);
    } else {
      tableChecks[table] = 'ok';
    }
  }

  const failing = Object.entries(tableChecks).filter(([, s]) => s !== 'ok');
  if (failing.length > 0) {
    return {
      status: `table_error: ${failing.map(([t, s]) => `${t}(${s})`).join('; ')}`.slice(0, 240),
      configured: true,
      tables: tableChecks,
    };
  }

  return { status: 'ok', configured: true, tables: tableChecks };
}

// ---------------------------------------------------------------------------
// Jobs Table Operations (Resumable SSE State)
// ---------------------------------------------------------------------------
export async function createJob(job: Omit<JobRecord, 'created_at' | 'updated_at'>): Promise<JobRecord> {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    throw new Error('Supabase is not configured (missing SUPABASE_SERVICE_ROLE_KEY).');
  }
  const { data, error } = await supabase
    .from('jobs')
    .insert({
      id: job.id,
      input: job.input,
      use_case: job.use_case,
      status: job.status,
      stage: job.stage,
      events_json: job.events_json,
      partial_json: job.partial_json,
      guide_slug: job.guide_slug,
      error: job.error ? redactSecrets(job.error) : null,
    })
    .select('*')
    .single();

  if (error || !data) {
    throw new Error(`Failed to create job: ${redactSecrets(error?.message ?? 'unknown error')}`);
  }
  return data as JobRecord;
}

export async function getJob(id: string): Promise<JobRecord | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;
  const { data, error } = await supabase.from('jobs').select('*').eq('id', id).maybeSingle();
  if (error || !data) return null;
  return {
    id: String(data.id),
    input: String(data.input),
    use_case: String(data.use_case),
    status: data.status as JobStatus,
    stage: String(data.stage),
    events_json: Array.isArray(data.events_json) ? (data.events_json as SSEEvent[]) : [],
    partial_json: data.partial_json ?? null,
    guide_slug: data.guide_slug ? String(data.guide_slug) : null,
    error: data.error ? String(data.error) : null,
    created_at: data.created_at ? String(data.created_at) : undefined,
    updated_at: data.updated_at ? String(data.updated_at) : undefined,
  };
}

export async function updateJob(
  id: string,
  patch: Partial<Pick<JobRecord, 'status' | 'stage' | 'events_json' | 'partial_json' | 'guide_slug' | 'error'>>
): Promise<void> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return;
  const cleanPatch = {
    ...patch,
    ...(patch.error !== undefined ? { error: patch.error ? redactSecrets(patch.error) : null } : {}),
  };
  await supabase.from('jobs').update(cleanPatch).eq('id', id);
}

// ---------------------------------------------------------------------------
// DB-Backed Daily Global Live Run Limit (usage_limits)
// ---------------------------------------------------------------------------
export async function reserveDailyLiveRun(
  dailyLimit = 50,
  dateKey?: string
): Promise<{ allowed: boolean; count: number; limit: number }> {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return { allowed: true, count: 0, limit: dailyLimit };
  }
  const key = dateKey ?? new Date().toISOString().slice(0, 10);
  const { data: existing } = await supabase
    .from('usage_limits')
    .select('live_runs_count')
    .eq('date_key', key)
    .maybeSingle();

  const current = Number(existing?.live_runs_count ?? 0);
  if (current >= dailyLimit) {
    return { allowed: false, count: current, limit: dailyLimit };
  }

  const nextCount = current + 1;
  const { error } = await supabase
    .from('usage_limits')
    .upsert({ date_key: key, live_runs_count: nextCount }, { onConflict: 'date_key' });

  if (error) {
    return { allowed: true, count: current, limit: dailyLimit };
  }
  return { allowed: true, count: nextCount, limit: dailyLimit };
}

// ---------------------------------------------------------------------------
// Guides Table Operations (Supabase Postgres exclusive)
// ---------------------------------------------------------------------------
export interface StoredGuideSummary {
  slug: string;
  useCaseKey: string;
  appName: string;
  authType: string;
  difficulty: string | null;
  provenance: GuideProvenance;
  updatedAt: string;
  ladderPreview?: Array<{ id: string; label: string; status: string | null }>;
  handsOnPreview?: string | null;
  waitPreview?: string | null;
}

export async function saveGuide(guide: Guide): Promise<void> {
  const validated = GuideSchema.parse(stripLongDashesDeep(guide));
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    throw new Error('Supabase is not configured (missing SUPABASE_SERVICE_ROLE_KEY).');
  }

  const { error } = await supabase.from('guides').upsert(
    {
      slug: validated.slug,
      domain: extractDomain(validated),
      use_case: validated.useCaseKey,
      guide_json: validated,
      label: toDbLabel(validated.provenance),
    },
    { onConflict: 'slug' }
  );

  if (error) {
    throw new Error(`Failed to persist guide to Supabase: ${redactSecrets(error.message)}`);
  }
}

export async function getGuideBySlug(
  slug: string,
  useCaseKey?: string
): Promise<Guide | null> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return null;

  let query = supabase.from('guides').select('guide_json, use_case').eq('slug', slug);
  if (useCaseKey) {
    query = query.eq('use_case', useCaseKey);
  }
  const { data, error } = await query.maybeSingle();
  if (error || !data?.guide_json) return null;

  const validated = GuideSchema.safeParse(data.guide_json);
  return validated.success ? stripLongDashesDeep(validated.data) : null;
}

export async function listStoredGuides(): Promise<StoredGuideSummary[]> {
  const supabase = getSupabaseAdmin();
  if (!supabase) return [];

  const { data, error } = await supabase
    .from('guides')
    .select('slug, use_case, label, guide_json, updated_at')
    .order('updated_at', { ascending: false });

  if (error || !Array.isArray(data)) return [];

  const items: StoredGuideSummary[] = [];
  for (const row of data) {
    const g = GuideSchema.safeParse(row.guide_json);
    if (!g.success) continue;
    const clean = stripLongDashesDeep(g.data);
    items.push({
      slug: String(row.slug),
      useCaseKey: String(row.use_case || clean.useCaseKey),
      appName: clean.appName,
      authType: clean.verdictCard.authType,
      difficulty: clean.verdictCard.difficulty,
      provenance: fromDbLabel(String(row.label)),
      updatedAt: String(row.updated_at || clean.generatedAt),
      ladderPreview: clean.verdictCard.ladder.map((r) => ({
        id: r.id,
        label: r.id.slice(0, 2),
        status: r.status,
      })),
      handsOnPreview: clean.verdictCard.timeModel.handsOnEffort.display,
      waitPreview: clean.verdictCard.timeModel.providerReviewWait.display,
    });
  }
  return items;
}

export async function recordGuideRun(run: {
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
    const supabase = getSupabaseAdmin();
    if (!supabase) return;
    const mappedStatus: JobStatus =
      run.status === 'short_circuited' ? 'completed' : run.status;
    await supabase.from('jobs').upsert(
      {
        id: run.id,
        input: run.query,
        use_case: run.useCaseKey,
        status: mappedStatus,
        stage: 'publish',
        partial_json: {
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
    // Telemetry logging must never break generation
  }
}

export function loadSeedApps(): SeedApp[] {
  const seedPath = path.join(process.cwd(), 'data', 'seed-apps.json');
  if (!fs.existsSync(seedPath)) return [];
  const raw = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
  const arr = Array.isArray(raw) ? raw : [];
  return arr
    .map((item) => SeedAppSchema.safeParse(item))
    .filter((r) => r.success)
    .map((r) => r.data);
}

export function loadDemoGuideFile(slug: string): Guide | null {
  if (!/^[a-z0-9-]+$/.test(slug)) return null;
  const demoPath = path.join(process.cwd(), 'data', 'demo-guides', `${slug}.json`);
  if (!fs.existsSync(demoPath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(demoPath, 'utf8'));
    const parsed = GuideSchema.safeParse(raw);
    return parsed.success ? stripLongDashesDeep(parsed.data) : null;
  } catch {
    return null;
  }
}

export function listDemoGuideFiles(): StoredGuideSummary[] {
  const dir = path.join(process.cwd(), 'data', 'demo-guides');
  if (!fs.existsSync(dir)) return [];
  const results: StoredGuideSummary[] = [];
  for (const file of fs.readdirSync(dir)) {
    if (!file.endsWith('.json')) continue;
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      const parsed = GuideSchema.safeParse(raw);
      if (parsed.success) {
        const g = parsed.data;
        results.push({
          slug: g.slug,
          useCaseKey: g.useCaseKey,
          appName: g.appName,
          authType: g.verdictCard.authType,
          difficulty: g.verdictCard.difficulty,
          provenance: g.provenance,
          updatedAt: g.generatedAt,
          ladderPreview: g.verdictCard.ladder.map((r) => ({
            id: r.id,
            label: r.id.slice(0, 2),
            status: r.status,
          })),
          handsOnPreview: g.verdictCard.timeModel.handsOnEffort.display,
          waitPreview: g.verdictCard.timeModel.providerReviewWait.display,
        });
      }
    } catch {
      // skip invalid file
    }
  }
  return results;
}
