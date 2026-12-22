const WINDOW_MS = 60 * 60 * 1000; // 1 hour sliding window
const DEFAULT_RATE_LIMIT_MAX_PER_HOUR = 5;
const DEFAULT_MAX_CONCURRENT_JOBS = 2;
const DEFAULT_MAX_DAILY_LIVE_RUNS = 50;
const MAX_TRACKED_IPS = 10_000;

const ipHits = new Map<string, number[]>();
let activeJobs = 0;

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return parsed;
}

export function getRateLimitMaxPerHour(): number {
  return parsePositiveInt(process.env.RATE_LIMIT_MAX_PER_HOUR, DEFAULT_RATE_LIMIT_MAX_PER_HOUR);
}

export function getMaxConcurrentJobs(): number {
  return parsePositiveInt(process.env.MAX_CONCURRENT_JOBS, DEFAULT_MAX_CONCURRENT_JOBS);
}

export function getMaxDailyLiveRuns(): number {
  return parsePositiveInt(process.env.MAX_DAILY_LIVE_RUNS, DEFAULT_MAX_DAILY_LIVE_RUNS);
}

/**
 * Extracts a best-effort client IP from standard proxy headers.
 * Never throws; returns "unknown" when no valid IP header is present.
 */
export function getClientIp(req: Request): string {
  const candidates = [
    req.headers.get('x-forwarded-for')?.split(',')[0],
    req.headers.get('x-real-ip'),
    req.headers.get('cf-connecting-ip'),
  ];

  for (const raw of candidates) {
    if (!raw) continue;
    const trimmed = raw.trim();
    if (trimmed && trimmed.length <= 64 && /^[a-fA-F0-9.:]+$/.test(trimmed)) {
      return trimmed;
    }
  }

  return 'unknown';
}

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  limit: number;
  resetAt: number;
  retryAfterSeconds: number;
}

function pruneExpired(now: number): void {
  const cutoff = now - WINDOW_MS;
  for (const [key, timestamps] of ipHits.entries()) {
    const fresh = timestamps.filter((ts) => ts > cutoff);
    if (fresh.length === 0) {
      ipHits.delete(key);
    } else if (fresh.length !== timestamps.length) {
      ipHits.set(key, fresh);
    }
  }
}

/**
 * Per-IP sliding-window rate limiter (default 20 requests/hour).
 * Records a hit only when the request is allowed.
 */
export function checkRateLimit(ip: string, now: number = Date.now()): RateLimitResult {
  const limit = getRateLimitMaxPerHour();
  const key = ip.trim() || 'unknown';
  const cutoff = now - WINDOW_MS;

  if (ipHits.size > MAX_TRACKED_IPS) {
    pruneExpired(now);
  }

  const existing = ipHits.get(key) ?? [];
  const fresh = existing.filter((ts) => ts > cutoff);

  if (fresh.length >= limit) {
    const oldest = fresh[0] ?? now;
    const resetAt = oldest + WINDOW_MS;
    const retryAfterSeconds = Math.max(1, Math.ceil((resetAt - now) / 1000));
    ipHits.set(key, fresh);
    return {
      allowed: false,
      remaining: 0,
      limit,
      resetAt,
      retryAfterSeconds,
    };
  }

  fresh.push(now);
  ipHits.set(key, fresh);

  const oldest = fresh[0] ?? now;
  const resetAt = oldest + WINDOW_MS;
  return {
    allowed: true,
    remaining: Math.max(0, limit - fresh.length),
    limit,
    resetAt,
    retryAfterSeconds: 0,
  };
}

export interface JobSlotHandle {
  acquired: boolean;
  active: number;
  limit: number;
  release: () => void;
}

/**
 * Acquires a global concurrency slot (default max 4 concurrent pipeline jobs).
 * The returned release() function is idempotent and safe to call in finally blocks.
 */
export function acquireJobSlot(): JobSlotHandle {
  const limit = getMaxConcurrentJobs();
  if (activeJobs >= limit) {
    return {
      acquired: false,
      active: activeJobs,
      limit,
      release: () => undefined,
    };
  }

  activeJobs += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    activeJobs = Math.max(0, activeJobs - 1);
  };

  return {
    acquired: true,
    active: activeJobs,
    limit,
    release,
  };
}

/**
 * Test helper to clear in-memory limiter and concurrency state.
 */
export function _resetRateLimitStateForTests(): void {
  ipHits.clear();
  activeJobs = 0;
}
