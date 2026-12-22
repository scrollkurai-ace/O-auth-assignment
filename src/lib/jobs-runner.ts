import 'server-only';
import { updateJob, type JobStatus } from './db';
import { runPipeline } from './pipeline';
import { checkComposio, probeOAuth } from './probes';
import { safeFetch, redactSecrets, type JobSlotHandle } from './security';
import type { AmbiguityCandidate, SSEEvent, UseCaseContext } from './schema';

type Listener = (event: SSEEvent) => void;

interface ActiveJobState {
  jobId: string;
  events: SSEEvent[];
  listeners: Set<Listener>;
  finished: boolean;
  status: JobStatus;
  stage: string;
  partialJson: unknown | null;
  guideSlug: string | null;
  error: string | null;
  persistChain: Promise<void>;
}

// Keep active jobs across route invocations in the same Node process
const globalForJobs = globalThis as unknown as {
  __oauthReadinessActiveJobs?: Map<string, ActiveJobState>;
};
const activeJobs =
  globalForJobs.__oauthReadinessActiveJobs ??
  (globalForJobs.__oauthReadinessActiveJobs = new Map<string, ActiveJobState>());

const IMMEDIATE_FLUSH_TYPES = new Set<SSEEvent['type']>([
  'stage_start',
  'ambiguity',
  'partial_verdict',
  'claim_verified',
  'guide_ready',
  'error',
  'done',
]);

function enqueuePersist(state: ActiveJobState, force = false): void {
  if (!force && state.events.length % 3 !== 0) return;
  const snapshotEvents = state.events.slice(-120);
  const patch = {
    status: state.status,
    stage: state.stage,
    events_json: snapshotEvents,
    partial_json: state.partialJson,
    guide_slug: state.guideSlug,
    error: state.error,
  };
  state.persistChain = state.persistChain
    .then(() => updateJob(state.jobId, patch))
    .catch(() => {
      // Never break live streaming on transient telemetry write failures
    });
}

export function getActiveJobState(jobId: string): ActiveJobState | undefined {
  return activeJobs.get(jobId);
}

export function subscribeToJob(jobId: string, listener: Listener): () => void {
  const state = activeJobs.get(jobId);
  if (!state) return () => undefined;
  state.listeners.add(listener);
  return () => {
    state.listeners.delete(listener);
  };
}

export interface StartJobArgs {
  jobId: string;
  query: string;
  slug?: string;
  useCase: UseCaseContext;
  refresh?: boolean;
  selectedCandidate?: AmbiguityCandidate;
  slot: JobSlotHandle;
}

/**
 * Starts a pipeline execution detached from any single HTTP SSE connection.
 * Every SSEEvent is persisted to Supabase `jobs.events_json` so refreshing
 * `/jobs/[id]` resumes cleanly from DB state.
 */
export function startJobExecution(args: StartJobArgs): void {
  if (activeJobs.has(args.jobId)) {
    args.slot.release();
    return;
  }

  const state: ActiveJobState = {
    jobId: args.jobId,
    events: [],
    listeners: new Set(),
    finished: false,
    status: 'running',
    stage: 'resolve',
    partialJson: null,
    guideSlug: null,
    error: null,
    persistChain: Promise.resolve(),
  };

  activeJobs.set(args.jobId, state);

  const emit = (rawEvent: SSEEvent) => {
    const event =
      rawEvent.type === 'error'
        ? { ...rawEvent, message: redactSecrets(rawEvent.message) }
        : rawEvent;

    state.events.push(event);

    if (event.type === 'stage_start' || event.type === 'stage_progress') {
      state.stage = event.stage;
    } else if (event.type === 'partial_verdict') {
      state.partialJson = {
        slug: event.slug,
        appName: event.appName,
        authType: event.authType,
        managedAuthStatus: event.managedAuthStatus,
        managedAuthSlug: event.managedAuthSlug,
        shortCircuited: event.shortCircuited,
        note: event.note,
      };
    } else if (event.type === 'ambiguity') {
      state.status = 'needs_disambiguation';
      state.partialJson = {
        candidates: event.candidates,
        message: event.message,
      };
    } else if (event.type === 'guide_ready') {
      state.guideSlug = event.slug;
      state.status = event.guide.verificationLedger.stats.partial ? 'partial' : 'completed';
      state.partialJson = {
        ...(typeof state.partialJson === 'object' && state.partialJson ? state.partialJson : {}),
        llmProvider: event.guide.verificationLedger.stats.llmProvider ?? null,
        fallbackUsed: event.guide.verificationLedger.stats.fallbackUsed ?? false,
        searchGrounded: event.guide.verificationLedger.stats.searchGrounded ?? false,
        difficulty: event.guide.verdictCard.difficulty,
      };
    } else if (event.type === 'error' && !event.recoverable) {
      state.error = event.message;
      state.status = 'failed';
    } else if (event.type === 'done') {
      if (state.status === 'running') {
        state.status = event.slug ? 'completed' : 'failed';
      }
      if (event.slug && !state.guideSlug) {
        state.guideSlug = event.slug;
      }
    }

    for (const listener of state.listeners) {
      try {
        listener(event);
      } catch {
        // listener disconnected
      }
    }

    enqueuePersist(state, IMMEDIATE_FLUSH_TYPES.has(event.type));
  };

  void (async () => {
    try {
      await runPipeline({
        query: args.query,
        slug: args.slug,
        useCase: args.useCase,
        refresh: args.refresh,
        selectedCandidate: args.selectedCandidate,
        emit,
        deps: {
          safeFetch,
          probeOAuth: (resolved, signal) => probeOAuth(resolved, signal, safeFetch),
          checkComposio: (appName, slug, signal) =>
            checkComposio(appName, slug, signal, safeFetch),
        },
      });
    } catch (err) {
      const message = redactSecrets(
        err instanceof Error ? err.message : 'Unexpected background job failure.'
      );
      emit({
        type: 'error',
        message,
        recoverable: false,
        timestamp: new Date().toISOString(),
      });
      emit({
        type: 'done',
        slug: null,
        durationMs: 0,
        cached: false,
        timestamp: new Date().toISOString(),
      });
    } finally {
      state.finished = true;
      enqueuePersist(state, true);
      await state.persistChain;
      args.slot.release();
      // Keep finished event buffer briefly for immediate post-finish reconnects
      setTimeout(() => {
        activeJobs.delete(args.jobId);
      }, 60_000).unref?.();
    }
  })();
}
