import { NextRequest, NextResponse } from 'next/server';
import { getJob } from '@/lib/db';
import { getActiveJobState, subscribeToJob } from '@/lib/jobs-runner';
import type { SSEEvent } from '@/lib/schema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TERMINAL_STATUSES = new Set(['completed', 'partial', 'needs_disambiguation', 'failed']);

function encodeSse(event: SSEEvent): Uint8Array {
  return new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`);
}

function encodeHeartbeat(): Uint8Array {
  return new TextEncoder().encode(`: heartbeat ${Date.now()}\n\n`);
}

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  if (!UUID_REGEX.test(id)) {
    return NextResponse.json({ error: 'Invalid job ID format.' }, { status: 400 });
  }

  const job = await getJob(id);
  if (!job) {
    return NextResponse.json({ error: 'Job not found.' }, { status: 404 });
  }

  const active = getActiveJobState(id);
  const initialEvents = active && active.events.length >= job.events_json.length
    ? active.events
    : job.events_json;

  let cleanupAll: () => void = () => undefined;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const safeEnqueue = (chunk: Uint8Array) => {
        if (closed) return;
        try {
          controller.enqueue(chunk);
        } catch {
          closed = true;
        }
      };

      const closeStream = () => {
        if (closed) return;
        closed = true;
        cleanupAll();
        try {
          controller.close();
        } catch {
          // already closed
        }
      };

      // 1. Replay persisted snapshots immediately (supports seamless browser refresh)
      const sentCount = initialEvents.length;
      for (const ev of initialEvents) {
        safeEnqueue(encodeSse(ev));
      }

      // 2. If already terminal, close right away
      const alreadyFinished =
        TERMINAL_STATUSES.has(job.status) || Boolean(active?.finished);
      if (alreadyFinished) {
        const hasDone = initialEvents.some((e) => e.type === 'done');
        if (!hasDone) {
          safeEnqueue(
            encodeSse({
              type: 'done',
              slug: active?.guideSlug ?? job.guide_slug,
              durationMs: 0,
              cached: false,
              timestamp: new Date().toISOString(),
            })
          );
        }
        closeStream();
        return;
      }

      // 3. Subscribe to live updates if active in this process; otherwise poll DB snapshots
      let unsubscribe: () => void = () => undefined;
      let pollTimer: ReturnType<typeof setInterval> | null = null;
      let lastDbCount = sentCount;

      if (active && !active.finished) {
        unsubscribe = subscribeToJob(id, (ev) => {
          safeEnqueue(encodeSse(ev));
          if (ev.type === 'done') {
            closeStream();
          }
        });
      } else {
        pollTimer = setInterval(async () => {
          if (closed) return;
          const latest = await getJob(id).catch(() => null);
          if (!latest) return;
          if (latest.events_json.length > lastDbCount) {
            for (let i = lastDbCount; i < latest.events_json.length; i += 1) {
              safeEnqueue(encodeSse(latest.events_json[i]));
            }
            lastDbCount = latest.events_json.length;
          }
          if (TERMINAL_STATUSES.has(latest.status)) {
            if (!latest.events_json.some((e) => e.type === 'done')) {
              safeEnqueue(
                encodeSse({
                  type: 'done',
                  slug: latest.guide_slug,
                  durationMs: 0,
                  cached: false,
                  timestamp: new Date().toISOString(),
                })
              );
            }
            closeStream();
          }
        }, 1500);
      }

      // 4. 10-second SSE heartbeat to keep proxies/connections alive
      const heartbeatTimer = setInterval(() => {
        safeEnqueue(encodeHeartbeat());
      }, 10_000);

      const onAbort = () => closeStream();
      req.signal.addEventListener('abort', onAbort, { once: true });

      cleanupAll = () => {
        unsubscribe();
        if (pollTimer) clearInterval(pollTimer);
        clearInterval(heartbeatTimer);
        req.signal.removeEventListener('abort', onAbort);
      };
    },
    cancel() {
      cleanupAll();
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
