import { NextResponse } from 'next/server';
import { ensureDbReady } from '@/lib/db';
import type { HealthResponse } from '@/lib/api-contracts';

export const dynamic = 'force-dynamic';

export async function GET() {
  let dbReady = false;
  try {
    await ensureDbReady();
    dbReady = true;
  } catch {
    dbReady = false;
  }

  const body: HealthResponse = {
    ok: dbReady,
    dbReady,
    geminiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_API_KEY?.trim()),
    model: process.env.GEMINI_MODEL?.trim() || 'gemini-2.5-flash',
    judgeModel: process.env.GEMINI_JUDGE_MODEL?.trim() || 'gemini-2.5-flash-lite',
    searchGrounding: (process.env.GEMINI_USE_SEARCH_GROUNDING ?? 'true').toLowerCase() !== 'false',
    storageMode: process.env.TURSO_DATABASE_URL?.trim() ? 'turso' : 'local_sqlite',
  };

  return NextResponse.json(body, { status: dbReady ? 200 : 503 });
}
