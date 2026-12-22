import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
  createJob,
  getGuideBySlug,
  isSupabaseConfigured,
  loadDemoGuideFile,
  reserveDailyLiveRun,
} from '@/lib/db';
import { startJobExecution } from '@/lib/jobs-runner';
import {
  acquireJobSlot,
  checkRateLimit,
  getClientIp,
  getMaxDailyLiveRuns,
  redactSecrets,
} from '@/lib/security';
import {
  DEFAULT_USE_CASE,
  GenerateRequestSchema,
  formatUseCaseLabel,
  makeUseCaseKey,
  slugifyApp,
  type UseCaseContext,
} from '@/lib/schema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function buildUseCase(partial?: Partial<UseCaseContext>): UseCaseContext {
  const merged = {
    audience: partial?.audience ?? DEFAULT_USE_CASE.audience,
    scopeTier: partial?.scopeTier ?? DEFAULT_USE_CASE.scopeTier,
    tokenStorage: partial?.tokenStorage ?? DEFAULT_USE_CASE.tokenStorage,
    appType: partial?.appType ?? DEFAULT_USE_CASE.appType,
  };
  return {
    ...merged,
    label: partial?.label?.trim() || formatUseCaseLabel(merged),
  };
}

export async function POST(req: NextRequest) {
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON request body.' }, { status: 400 });
  }

  const parsed = GenerateRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: 'Invalid job request.', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const input = parsed.data;
  const useCase = buildUseCase(input.useCase);
  const useCaseKey = makeUseCaseKey(useCase);
  const candidateSlug = input.selectedCandidate?.slug || input.slug || slugifyApp(input.query);

  // Cached guides are unlimited and skip rate limits / daily caps unless refresh=true
  if (!input.refresh && !input.selectedCandidate) {
    const dbHit = await getGuideBySlug(candidateSlug, useCaseKey).catch(() => null);
    const demoHit = !dbHit ? loadDemoGuideFile(candidateSlug) : null;
    const hit = dbHit ?? (demoHit && demoHit.useCaseKey === useCaseKey ? demoHit : null);
    if (hit) {
      return NextResponse.json({
        cached: true,
        guideSlug: hit.slug,
        useCaseKey: hit.useCaseKey,
      });
    }
  }

  if (!isSupabaseConfigured()) {
    return NextResponse.json(
      { error: 'Supabase Postgres is not configured (missing SUPABASE_SERVICE_ROLE_KEY).' },
      { status: 503 }
    );
  }

  // Per-IP rate limit (default 5 live runs/hr)
  const ip = getClientIp(req);
  const rate = checkRateLimit(ip);
  if (!rate.allowed) {
    return NextResponse.json(
      {
        error: `Rate limit exceeded (${rate.limit} live runs/hour). Cached guides remain unlimited.`,
        retryAfterSec: rate.retryAfterSeconds,
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(rate.retryAfterSeconds),
          'X-RateLimit-Remaining': '0',
        },
      }
    );
  }

  // Global concurrency cap (default 2 live jobs)
  const slot = acquireJobSlot();
  if (!slot.acquired) {
    return NextResponse.json(
      {
        error: `Server is at max concurrent live jobs (${slot.limit}). Please retry in a few seconds.`,
      },
      { status: 429, headers: { 'Retry-After': '5' } }
    );
  }

  // DB-backed global daily cap (default 50 live runs/day in usage_limits)
  const daily = await reserveDailyLiveRun(getMaxDailyLiveRuns());
  if (!daily.allowed) {
    slot.release();
    return NextResponse.json(
      {
        error: `Daily live-run quota reached (${daily.count}/${daily.limit}). Cached guides remain available.`,
      },
      { status: 429, headers: { 'Retry-After': '3600' } }
    );
  }

  const jobId = crypto.randomUUID();
  try {
    await createJob({
      id: jobId,
      input: input.query,
      use_case: useCaseKey,
      status: 'running',
      stage: 'resolve',
      events_json: [],
      partial_json: null,
      guide_slug: null,
      error: null,
    });
  } catch (err) {
    slot.release();
    return NextResponse.json(
      { error: redactSecrets(err instanceof Error ? err.message : 'Failed to create job.') },
      { status: 500 }
    );
  }

  startJobExecution({
    jobId,
    query: input.query,
    slug: input.slug,
    useCase,
    refresh: input.refresh,
    selectedCandidate: input.selectedCandidate,
    slot,
  });

  return NextResponse.json(
    {
      cached: false,
      jobId,
      status: 'running',
      useCaseKey,
      dailyRunsUsed: daily.count,
      dailyRunsLimit: daily.limit,
    },
    { status: 201 }
  );
}
