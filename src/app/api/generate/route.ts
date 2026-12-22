import { NextRequest, NextResponse } from 'next/server';
import { getGuideBySlug, loadDemoGuideFile, reserveDailyLiveRun } from '@/lib/db';
import { runPipeline } from '@/lib/pipeline';
import { checkComposio, probeOAuth } from '@/lib/probes';
import {
  acquireJobSlot,
  checkRateLimit,
  getClientIp,
  getMaxDailyLiveRuns,
  safeFetch,
} from '@/lib/security';
import {
  DEFAULT_USE_CASE,
  GenerateRequestSchema,
  formatUseCaseLabel,
  makeUseCaseKey,
  slugifyApp,
  type SSEEvent,
  type UseCaseContext,
} from '@/lib/schema';

export const dynamic = 'force-dynamic';
export const maxDuration = 120;

function encodeSse(event: SSEEvent): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
}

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
      { error: 'Invalid generation request.', details: parsed.error.flatten() },
      { status: 400 }
    );
  }

  const input = parsed.data;
  const ip = getClientIp(req);
  const rate = checkRateLimit(ip);
  if (!rate.allowed) {
    const retryAfterSec = Math.max(1, Math.ceil((rate.resetAt - Date.now()) / 1000));
    return NextResponse.json(
      {
        error: `Rate limit exceeded (${rate.limit} investigations/hour). Please try again shortly.`,
        retryAfterSec,
      },
      {
        status: 429,
        headers: {
          'Retry-After': String(retryAfterSec),
          'X-RateLimit-Remaining': '0',
        },
      }
    );
  }

  const useCase = buildUseCase(input.useCase);
  const useCaseKey = makeUseCaseKey(useCase);
  const candidateSlug = input.selectedCandidate?.slug || input.slug || slugifyApp(input.query);

  // Fast cache hit path (skip when refresh=true or disambiguating candidate)
  if (!input.refresh && !input.selectedCandidate) {
    const dbHit = await getGuideBySlug(candidateSlug, useCaseKey).catch(() => null);
    const demoHit = !dbHit ? loadDemoGuideFile(candidateSlug) : null;
    const hit = dbHit ?? (demoHit && demoHit.useCaseKey === useCaseKey ? demoHit : null);

    if (hit) {
      const now = new Date().toISOString();
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(
            encodeSse({
              type: 'stage_start',
              stage: 'publish',
              message: `Loaded cached readiness guide for ${hit.appName}.`,
              timestamp: now,
            })
          );
          controller.enqueue(
            encodeSse({
              type: 'partial_verdict',
              slug: hit.slug,
              appName: hit.appName,
              authType: hit.verdictCard.authType,
              managedAuthStatus: hit.managedAuthCheck.status,
              managedAuthSlug: hit.managedAuthCheck.toolkitSlug,
              shortCircuited: hit.verdictCard.shortCircuited,
              note: 'Served from persisted cache. Use Refresh Live to re-verify.',
              timestamp: now,
            })
          );
          controller.enqueue(
            encodeSse({
              type: 'guide_ready',
              slug: hit.slug,
              useCaseKey: hit.useCaseKey,
              cached: true,
              guide: hit,
              timestamp: now,
            })
          );
          controller.enqueue(
            encodeSse({
              type: 'done',
              slug: hit.slug,
              durationMs: 0,
              cached: true,
              timestamp: now,
            })
          );
          controller.close();
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Accel-Buffering': 'no',
          'X-RateLimit-Remaining': String(rate.remaining),
        },
      });
    }
  }

  const slot = acquireJobSlot();
  if (!slot.acquired) {
    return NextResponse.json(
      {
        error: `Server is currently at max concurrent investigations (${slot.limit}). Please retry in a few seconds.`,
      },
      {
        status: 429,
        headers: { 'Retry-After': '5' },
      }
    );
  }

  const daily = await reserveDailyLiveRun(getMaxDailyLiveRuns());
  if (!daily.allowed) {
    slot.release();
    return NextResponse.json(
      {
        error: `Daily live-run quota reached (${daily.count}/${daily.limit}). Cached guides remain available.`,
      },
      {
        status: 429,
        headers: { 'Retry-After': '3600' },
      }
    );
  }

  const abortController = new AbortController();
  const onReqAbort = () => {
    abortController.abort(new Error('Client disconnected'));
  };
  req.signal.addEventListener('abort', onReqAbort, { once: true });

  const startedAt = Date.now();
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const safeEmit = (event: SSEEvent) => {
        if (closed) return;
        try {
          controller.enqueue(encodeSse(event));
        } catch {
          closed = true;
        }
      };

      try {
        await runPipeline({
          query: input.query,
          slug: input.slug,
          useCase,
          refresh: input.refresh,
          selectedCandidate: input.selectedCandidate,
          emit: safeEmit,
          signal: abortController.signal,
          deps: {
            safeFetch,
            probeOAuth: (resolved, signal) => probeOAuth(resolved, signal, safeFetch),
            checkComposio: (appName, slug, signal) =>
              checkComposio(appName, slug, signal, safeFetch),
          },
        });
      } catch (err) {
        const message =
          err instanceof Error ? err.message : 'Unexpected error during OAuth readiness investigation.';
        safeEmit({
          type: 'error',
          message,
          recoverable: false,
          timestamp: new Date().toISOString(),
        });
        safeEmit({
          type: 'done',
          slug: null,
          durationMs: Date.now() - startedAt,
          cached: false,
          timestamp: new Date().toISOString(),
        });
      } finally {
        req.signal.removeEventListener('abort', onReqAbort);
        slot.release();
        if (!closed) {
          closed = true;
          try {
            controller.close();
          } catch {
            // already closed
          }
        }
      }
    },
    cancel() {
      closed = true;
      abortController.abort(new Error('Stream cancelled by client'));
      req.signal.removeEventListener('abort', onReqAbort);
      slot.release();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'X-RateLimit-Remaining': String(rate.remaining),
    },
  });
}
