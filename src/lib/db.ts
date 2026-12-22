import { createClient, type Client } from '@libsql/client';
import fs from 'node:fs';
import path from 'node:path';
import {
  GuideSchema,
  SeedAppSchema,
  type Guide,
  type GuideProvenance,
  type SeedApp,
} from './schema';

let _client: Client | null = null;
let _initPromise: Promise<void> | null = null;

function resolveDbUrl(): string {
  if (process.env.TURSO_DATABASE_URL?.trim()) {
    return process.env.TURSO_DATABASE_URL.trim();
  }
  if (process.env.DATABASE_URL?.trim()) {
    return process.env.DATABASE_URL.trim();
  }
  if (process.env.VERCEL) {
    return 'file:/tmp/oauth-readiness.db';
  }
  const dataDir = path.join(process.cwd(), 'data');
  if (!fs.existsSync(dataDir)) {
    fs.mkdirSync(dataDir, { recursive: true });
  }
  return `file:${path.join(dataDir, 'oauth-readiness.db').replace(/\\/g, '/')}`;
}

export function getDbClient(): Client {
  if (!_client) {
    const url = resolveDbUrl();
    const authToken = process.env.TURSO_AUTH_TOKEN?.trim() || undefined;
    _client = createClient(authToken ? { url, authToken } : { url });
  }
  return _client;
}

export async function ensureDbReady(): Promise<Client> {
  const client = getDbClient();
  if (!_initPromise) {
    _initPromise = (async () => {
      await client.execute(`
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
        )
      `);
      await client.execute(`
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
        )
      `);
      await client.execute(`
        CREATE INDEX IF NOT EXISTS idx_guides_slug ON guides (slug)
      `);
      await client.execute(`
        CREATE INDEX IF NOT EXISTS idx_guides_updated ON guides (updated_at DESC)
      `);
    })().catch((err) => {
      _initPromise = null;
      throw err;
    });
  }
  await _initPromise;
  return client;
}

export interface StoredGuideSummary {
  slug: string;
  useCaseKey: string;
  appName: string;
  authType: string;
  difficulty: string;
  provenance: GuideProvenance;
  updatedAt: string;
}

export async function saveGuide(guide: Guide): Promise<void> {
  const validated = GuideSchema.parse(guide);
  const client = await ensureDbReady();
  const now = new Date().toISOString();
  await client.execute({
    sql: `
      INSERT INTO guides (slug, use_case_key, app_name, auth_type, difficulty, provenance, guide_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(slug, use_case_key) DO UPDATE SET
        app_name = excluded.app_name,
        auth_type = excluded.auth_type,
        difficulty = excluded.difficulty,
        provenance = excluded.provenance,
        guide_json = excluded.guide_json,
        updated_at = excluded.updated_at
    `,
    args: [
      validated.slug,
      validated.useCaseKey,
      validated.appName,
      validated.verdictCard.authType,
      validated.verdictCard.difficulty,
      validated.provenance,
      JSON.stringify(validated),
      now,
      now,
    ],
  });
}

export async function getGuideBySlug(
  slug: string,
  useCaseKey?: string
): Promise<Guide | null> {
  const client = await ensureDbReady();
  const res = useCaseKey
    ? await client.execute({
        sql: `SELECT guide_json FROM guides WHERE slug = ? AND use_case_key = ? LIMIT 1`,
        args: [slug, useCaseKey],
      })
    : await client.execute({
        sql: `SELECT guide_json FROM guides WHERE slug = ? ORDER BY updated_at DESC LIMIT 1`,
        args: [slug],
      });

  const row = res.rows[0];
  if (!row || typeof row.guide_json !== 'string') {
    return null;
  }
  const parsed = JSON.parse(row.guide_json);
  const validated = GuideSchema.safeParse(parsed);
  return validated.success ? validated.data : null;
}

export async function listStoredGuides(): Promise<StoredGuideSummary[]> {
  const client = await ensureDbReady();
  const res = await client.execute(`
    SELECT slug, use_case_key, app_name, auth_type, difficulty, provenance, updated_at
    FROM guides
    ORDER BY updated_at DESC
  `);
  return res.rows.map((r) => ({
    slug: String(r.slug),
    useCaseKey: String(r.use_case_key),
    appName: String(r.app_name),
    authType: String(r.auth_type),
    difficulty: String(r.difficulty),
    provenance: String(r.provenance) as GuideProvenance,
    updatedAt: String(r.updated_at),
  }));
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
    const client = await ensureDbReady();
    await client.execute({
      sql: `
        INSERT OR REPLACE INTO guide_runs
        (id, slug, query, use_case_key, status, duration_ms, input_tokens, output_tokens, estimated_cost_usd, error_message, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `,
      args: [
        run.id,
        run.slug,
        run.query,
        run.useCaseKey,
        run.status,
        run.durationMs ?? null,
        run.inputTokens ?? null,
        run.outputTokens ?? null,
        run.estimatedCostUsd ?? null,
        run.errorMessage ?? null,
        new Date().toISOString(),
      ],
    });
  } catch {
    // Logging run telemetry must never break user-facing generation
  }
}

export function loadSeedApps(): SeedApp[] {
  const seedPath = path.join(process.cwd(), 'data', 'seed-apps.json');
  if (!fs.existsSync(seedPath)) {
    return [];
  }
  const raw = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
  const arr = Array.isArray(raw) ? raw : [];
  return arr
    .map((item) => SeedAppSchema.safeParse(item))
    .filter((r) => r.success)
    .map((r) => r.data);
}

/**
 * Loads pre-built demo guide JSON files from data/demo-guides/*.json
 * when a guide is not yet persisted in SQLite. Never fakes live verification;
 * provenance is preserved verbatim from the JSON file.
 */
export function loadDemoGuideFile(slug: string): Guide | null {
  if (!/^[a-z0-9-]+$/.test(slug)) return null;
  const demoPath = path.join(process.cwd(), 'data', 'demo-guides', `${slug}.json`);
  if (!fs.existsSync(demoPath)) return null;
  try {
    const raw = JSON.parse(fs.readFileSync(demoPath, 'utf8'));
    const parsed = GuideSchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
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
        });
      }
    } catch {
      // skip invalid file
    }
  }
  return results;
}
