import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { checkSupabaseHealth, ensureDbReady, isSupabaseConfigured } from '@/lib/db';
import {
  generateStructured,
  getGeminiJudgeModel,
  getGeminiModel,
  getGroqModel,
  isGeminiConfigured,
  isGroqConfigured,
  isSearchGroundingEnabled,
  pingGemini,
  pingGroq,
  redactSecrets,
} from '@/lib/llm';
import type { HealthResponse } from '@/lib/api-contracts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const FailoverPingSchema = z.object({
  ok: z.boolean(),
  note: z.string(),
});

export async function GET(req: NextRequest) {
  const testFailover = req.nextUrl.searchParams.get('testFailover') === 'true';

  const [supabaseHealth, geminiPing, groqPing] = await Promise.all([
    checkSupabaseHealth(),
    pingGemini(),
    pingGroq(),
  ]);

  let localDbReady = false;
  if (supabaseHealth.status === 'ok') {
    localDbReady = true;
  } else {
    try {
      await ensureDbReady();
      localDbReady = true;
    } catch {
      localDbReady = false;
    }
  }

  let failoverTest: HealthResponse['failoverTest'];
  if (testFailover) {
    try {
      const res = await generateStructured({
        prompt: 'Return JSON {"ok": true, "note": "groq-failover-verified"}',
        schema: FailoverPingSchema,
        useSearch: true,
        maxOutputTokens: 512,
        temperature: 0,
        timeoutMs: 12_000,
        simulateGemini429: true,
      });
      failoverTest = {
        ok: res.provider === 'groq' && res.fallbackUsed && res.searchGrounded === false && res.data.ok,
        triggered: true,
        provider: res.provider,
        model: res.model,
        fallbackUsed: res.fallbackUsed,
        searchGrounded: res.searchGrounded,
        latencyMs: res.latencyMs,
      };
    } catch (err) {
      failoverTest = {
        ok: false,
        triggered: true,
        error: redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 220),
      };
    }
  }

  const storageMode: HealthResponse['storageMode'] = isSupabaseConfigured()
    ? 'supabase'
    : process.env.TURSO_DATABASE_URL?.trim()
      ? 'turso'
      : 'local_sqlite';

  const body: HealthResponse = {
    ok: localDbReady,
    supabase: supabaseHealth.status,
    supabaseTables: supabaseHealth.tables,
    gemini: geminiPing.status,
    groq: groqPing.status,
    ...(failoverTest ? { failoverTest } : {}),
    dbReady: localDbReady,
    geminiConfigured: isGeminiConfigured(),
    groqConfigured: isGroqConfigured(),
    model: getGeminiModel(),
    judgeModel: getGeminiJudgeModel(),
    groqModel: getGroqModel(),
    searchGrounding: isSearchGroundingEnabled(),
    storageMode,
  };

  return NextResponse.json(body, { status: localDbReady ? 200 : 503 });
}
