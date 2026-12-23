'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  XCircle,
} from 'lucide-react';
import type { AmbiguityCandidate, PipelineStage, ProbeRecord, SSEEvent } from '@/lib/schema';
import { cn, formatDuration } from '@/lib/utils';
import { AUTH_TYPE_META, DIFFICULTY_STYLES, MANAGED_AUTH_STYLES } from './ui-tokens';

const STAGES: Array<{ id: PipelineStage; label: string }> = [
  { id: 'resolve', label: 'Resolve' },
  { id: 'classify', label: 'Classify' },
  { id: 'research', label: 'Research' },
  { id: 'verify', label: 'Verify' },
  { id: 'probe', label: 'Probe' },
  { id: 'synthesize', label: 'Synthesize' },
  { id: 'publish', label: 'Publish' },
];

export interface InitialJobViewData {
  id: string;
  input: string;
  useCaseKey: string;
  status: 'running' | 'needs_disambiguation' | 'completed' | 'partial' | 'failed';
  stage: string;
  events: SSEEvent[];
  guideSlug: string | null;
  error: string | null;
}

function eventKey(ev: SSEEvent): string {
  const stage = 'stage' in ev ? ev.stage : '';
  const msg = 'message' in ev ? ev.message.slice(0, 40) : '';
  return `${ev.type}|${ev.timestamp}|${stage}|${msg}`;
}

export function JobStreamView({ initialJob }: { initialJob: InitialJobViewData }) {
  const router = useRouter();
  const [events, setEvents] = useState<SSEEvent[]>(initialJob.events);
  const [status, setStatus] = useState(initialJob.status);
  const [streamError, setStreamError] = useState<string | null>(initialJob.error);
  const [streamDisconnected, setStreamDisconnected] = useState(false);
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [redirectCountdown, setRedirectCountdown] = useState<number | null>(null);
  const [autoRedirectCancelled, setAutoRedirectCancelled] = useState(false);
  const [selectingCandidate, setSelectingCandidate] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [elapsedSec, setElapsedSec] = useState(0);
  const redirectedRef = useRef(false);
  const startTimeRef = useRef<number>(
    initialJob.events[0]?.timestamp ? Date.parse(initialJob.events[0].timestamp) || Date.now() : Date.now()
  );

  const isTerminal =
    status === 'completed' ||
    status === 'partial' ||
    status === 'needs_disambiguation' ||
    status === 'failed';

  const syncFromDb = useCallback(async () => {
    setCheckingStatus(true);
    try {
      const res = await fetch(`/api/jobs/${encodeURIComponent(initialJob.id)}`, {
        cache: 'no-store',
      });
      if (!res.ok) {
        setStreamError('Could not fetch job status from Supabase.');
        setStreamDisconnected(true);
        return;
      }
      const latest = (await res.json()) as {
        status: InitialJobViewData['status'];
        events_json: SSEEvent[];
        guide_slug: string | null;
        error: string | null;
      };
      if (Array.isArray(latest.events_json)) {
        setEvents(latest.events_json);
      }
      setStatus(latest.status);
      if (latest.error) setStreamError(latest.error);
      if (latest.status !== 'running') {
        setStreamDisconnected(false);
      }
    } catch {
      setStreamDisconnected(true);
      setStreamError('Network error while checking job status.');
    } finally {
      setCheckingStatus(false);
    }
  }, [initialJob.id]);

  useEffect(() => {
    if (isTerminal) return;

    const es = new EventSource(`/api/jobs/${encodeURIComponent(initialJob.id)}/stream`);
    const seen = new Set<string>(initialJob.events.map(eventKey));
    let errorCount = 0;

    es.onopen = () => {
      errorCount = 0;
      setStreamDisconnected(false);
    };

    es.onmessage = (msg) => {
      errorCount = 0;
      try {
        const parsed = JSON.parse(msg.data) as SSEEvent;
        const key = eventKey(parsed);
        if (!seen.has(key)) {
          seen.add(key);
          setEvents((prev) => [...prev, parsed]);
        }
        if (parsed.type === 'ambiguity') {
          setStatus('needs_disambiguation');
          es.close();
        } else if (parsed.type === 'guide_ready') {
          setStatus(parsed.guide.verificationLedger.stats.partial ? 'partial' : 'completed');
        } else if (parsed.type === 'error' && !parsed.recoverable) {
          setStreamError(parsed.message);
          setStatus('failed');
        } else if (parsed.type === 'done') {
          setStatus((prev) => (prev !== 'running' ? prev : parsed.slug ? 'completed' : 'failed'));
          es.close();
        }
      } catch {
        // ignore malformed chunk
      }
    };

    es.onerror = () => {
      errorCount += 1;
      // Avoid infinite spinners when stream closes early or errors repeatedly
      if (es.readyState === EventSource.CLOSED || errorCount >= 2) {
        es.close();
        setStreamDisconnected(true);
        void syncFromDb();
      }
    };

    return () => {
      es.close();
    };
  }, [initialJob.id, initialJob.events, isTerminal, syncFromDb]);

  const derived = useMemo(() => {
    let activeStage: PipelineStage = (initialJob.stage as PipelineStage) || 'resolve';
    const completedStages = new Set<PipelineStage>();
    const degradedStages = new Set<PipelineStage>();
    let pagesRead = 0;
    let pagesBlocked = 0;
    let verified = 0;
    let downgraded = 0;
    let dropped = 0;
    const probes: ProbeRecord[] = [];
    const logs: Array<{
      id: string;
      message: string;
      stage?: string;
      ts: string;
      kind: 'info' | 'warn' | 'err';
    }> = [];
    let partialVerdict: Extract<SSEEvent, { type: 'partial_verdict' }> | null = null;
    let ambiguity: Extract<SSEEvent, { type: 'ambiguity' }> | null = null;
    let guideReady: Extract<SSEEvent, { type: 'guide_ready' }> | null = null;
    let doneEvent: Extract<SSEEvent, { type: 'done' }> | null = null;

    const seenLogKeys = new Set<string>();
    const pushLog = (entry: {
      id: string;
      message: string;
      stage?: string;
      ts: string;
      kind: 'info' | 'warn' | 'err';
    }) => {
      const k = `${entry.stage ?? ''}|${entry.message}`;
      if (seenLogKeys.has(k)) return;
      seenLogKeys.add(k);
      logs.push(entry);
    };

    for (let idx = 0; idx < events.length; idx += 1) {
      const ev = events[idx];
      if (ev.type === 'stage_start') {
        const stageIdx = STAGES.findIndex((s) => s.id === ev.stage);
        for (let i = 0; i < stageIdx; i += 1) completedStages.add(STAGES[i].id);
        activeStage = ev.stage;
        if (/skipped|short-circuit/i.test(ev.message) && ev.stage === 'probe') {
          degradedStages.add('probe');
        }
        pushLog({ id: `l-${idx}`, message: ev.message, stage: ev.stage, ts: ev.timestamp, kind: 'info' });
      } else if (ev.type === 'stage_progress') {
        activeStage = ev.stage;
        pushLog({ id: `l-${idx}`, message: ev.message, stage: ev.stage, ts: ev.timestamp, kind: 'info' });
      } else if (ev.type === 'source_fetched') {
        if (ev.ok) pagesRead += 1;
        else {
          pagesBlocked += 1;
          degradedStages.add('research');
        }
        pushLog({
          id: `l-${idx}`,
          message: `${ev.ok ? 'Fetched' : 'Blocked'}: ${ev.title || ev.url}${ev.note ? ` (${ev.note})` : ''}`,
          stage: 'research',
          ts: ev.timestamp,
          kind: ev.ok ? 'info' : 'warn',
        });
      } else if (ev.type === 'claim_verified') {
        verified = ev.verified;
        downgraded = ev.downgraded;
        dropped = ev.dropped;
        if (ev.downgraded > 0 || ev.dropped > 0) degradedStages.add('verify');
      } else if (ev.type === 'probe_result') {
        probes.push(ev.probe);
      } else if (ev.type === 'partial_verdict') {
        partialVerdict = ev;
      } else if (ev.type === 'ambiguity') {
        ambiguity = ev;
      } else if (ev.type === 'guide_ready') {
        guideReady = ev;
        for (const s of STAGES) completedStages.add(s.id);
      } else if (ev.type === 'done') {
        doneEvent = ev;
      } else if (ev.type === 'error') {
        if (ev.stage) degradedStages.add(ev.stage);
        pushLog({
          id: `l-${idx}`,
          message: ev.message,
          stage: ev.stage,
          ts: ev.timestamp,
          kind: ev.recoverable ? 'warn' : 'err',
        });
      }
    }

    return {
      activeStage,
      completedStages,
      degradedStages,
      pagesRead,
      pagesBlocked,
      verified,
      downgraded,
      dropped,
      probes,
      logs,
      partialVerdict,
      ambiguity,
      guideReady,
      doneEvent,
    };
  }, [events, initialJob.stage]);

  const targetSlug = derived.guideReady?.slug ?? initialJob.guideSlug;

  useEffect(() => {
    if (
      !targetSlug ||
      (status !== 'completed' && status !== 'partial') ||
      autoRedirectCancelled ||
      redirectedRef.current
    ) {
      return;
    }
    setRedirectCountdown(2);
    const interval = setInterval(() => {
      setRedirectCountdown((c) => {
        if (c === null) return null;
        if (c <= 1) {
          clearInterval(interval);
          if (!redirectedRef.current) {
            redirectedRef.current = true;
            router.push(`/guide/${encodeURIComponent(targetSlug)}`);
          }
          return 0;
        }
        return c - 1;
      });
    }, 1000);
    return () => clearInterval(interval);
  }, [targetSlug, status, autoRedirectCancelled, router]);

  async function pickCandidate(candidate: AmbiguityCandidate) {
    setSelectingCandidate(true);
    try {
      const res = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: candidate.name,
          slug: candidate.slug,
          selectedCandidate: candidate,
          refresh: true,
        }),
      });
      const json = (await res.json()) as { jobId?: string; guideSlug?: string; error?: string };
      if (!res.ok) {
        setStreamError(json.error ?? 'Failed to start disambiguated job.');
        return;
      }
      if (json.jobId) {
        router.push(`/jobs/${encodeURIComponent(json.jobId)}`);
      } else if (json.guideSlug) {
        router.push(`/guide/${encodeURIComponent(json.guideSlug)}`);
      }
    } finally {
      setSelectingCandidate(false);
    }
  }

  useEffect(() => {
    if (isTerminal) return;
    const tick = () => {
      setElapsedSec(Math.max(0, Math.floor((Date.now() - startTimeRef.current) / 1000)));
    };
    tick();
    const id = window.setInterval(tick, 1000);
    return () => window.clearInterval(id);
  }, [isTerminal]);

  async function retryLive() {
    setRetrying(true);
    try {
      const res = await fetch('/api/jobs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          query: initialJob.input,
          refresh: true,
        }),
      });
      const json = (await res.json()) as { jobId?: string; guideSlug?: string; error?: string };
      if (!res.ok) {
        setStreamError(json.error ?? 'Could not start retry run.');
        return;
      }
      if (json.jobId) {
        router.push(`/jobs/${encodeURIComponent(json.jobId)}`);
      } else if (json.guideSlug) {
        router.push(`/guide/${encodeURIComponent(json.guideSlug)}`);
      }
    } finally {
      setRetrying(false);
    }
  }

  const stats = derived.guideReady?.guide.verificationLedger.stats;
  const activeSpinner = status === 'running' && !streamDisconnected;
  const readyVerdict = derived.guideReady?.guide.verdictCard;
  const isNonOAuthResult = Boolean(
    readyVerdict &&
      (readyVerdict.shortCircuited ||
        readyVerdict.authType === 'api_key_only' ||
        readyVerdict.authType === 'no_public_api' ||
        readyVerdict.authType === 'partner_only')
  );

  return (
    <div className="mx-auto max-w-5xl space-y-6 px-4 py-8 sm:px-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Link
          href="/"
          className="inline-flex items-center gap-1.5 text-xs font-medium text-zinc-600 hover:text-zinc-950"
        >
          <ArrowLeft className="h-3.5 w-3.5" /> Back to Directory
        </Link>
        <div className="flex items-center gap-2 font-mono text-[11px] text-zinc-500">
          <span>job:{initialJob.id.slice(0, 8)}</span>
          <span className="rounded border border-zinc-200 bg-white px-2 py-0.5 text-zinc-700">
            Resumable SSE
          </span>
        </div>
      </div>

      <div className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm dark:border-white/10 dark:bg-[#11141D] dark:ring-1 dark:ring-inset dark:ring-white/5">
        <div className="border-b border-slate-200/80 bg-gradient-to-r from-indigo-50/70 via-cyan-50/25 to-transparent px-5 py-4 sm:px-6 dark:border-white/10 dark:from-indigo-500/12 dark:via-cyan-500/5 dark:to-transparent">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="inline-flex items-center gap-1.5 font-mono text-[10.5px] uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
                <span className="h-1.5 w-1.5 rounded-full bg-teal-500 dark:bg-teal-400 animate-pulse" />
                Live Investigation Run
              </p>
              <h1 className="mt-1 truncate text-xl font-semibold tracking-tight text-slate-900 sm:text-2xl dark:text-slate-50">
                {initialJob.input}
              </h1>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400" aria-live="polite">
                {activeSpinner
                  ? 'Typical run: 15-45s. Safe to refresh, progress resumes automatically.'
                  : 'Stage snapshots persist to Supabase Postgres: refreshing this tab resumes safely.'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {activeSpinner && (
                <span
                  aria-live="polite"
                  className="inline-flex items-center gap-1.5 rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-1 font-mono text-[11px] font-medium tabular-nums text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300"
                >
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-cyan-600 dark:text-cyan-400" />
                  Running · {elapsedSec}s elapsed
                </span>
              )}
              {status === 'running' && streamDisconnected && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5" /> Stream Closed
                </span>
              )}
              {status === 'completed' && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Completed
                </span>
              )}
              {status === 'partial' && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300">
                  <AlertTriangle className="h-3.5 w-3.5" /> Partial Result
                </span>
              )}
              {status === 'needs_disambiguation' && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-violet-200 bg-violet-50 px-2.5 py-1 text-xs font-medium text-violet-700 dark:border-violet-500/30 dark:bg-violet-500/15 dark:text-violet-300">
                  <Sparkles className="h-3.5 w-3.5" /> Needs Selection
                </span>
              )}
              {status === 'failed' && (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-rose-200 bg-rose-50 px-2.5 py-1 text-xs font-medium text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300">
                  <XCircle className="h-3.5 w-3.5" /> Failed
                </span>
              )}
            </div>
          </div>
        </div>

        <div className="space-y-5 p-5 sm:p-6">
          {/* 7-Stage Pipeline Stepper */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:flex lg:items-center lg:gap-0">
            {STAGES.map((stage, idx) => {
              const done = derived.completedStages.has(stage.id);
              const degraded = derived.degradedStages.has(stage.id);
              const active = !done && activeSpinner && derived.activeStage === stage.id;
              return (
                <div key={stage.id} className="flex flex-1 items-center">
                  <div
                    className={cn(
                      'flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-xs font-medium transition-all duration-150',
                      done && !degraded
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300'
                        : done && degraded
                          ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300'
                          : active
                            ? 'border-indigo-400 bg-indigo-50/90 text-indigo-800 ring-2 ring-indigo-500/25 dark:border-indigo-400/60 dark:bg-indigo-500/15 dark:text-indigo-200 dark:ring-cyan-400/25'
                            : 'border-slate-200/80 bg-slate-50/60 text-slate-500 dark:border-white/10 dark:bg-[#161B27] dark:text-slate-400'
                    )}
                  >
                    {done && !degraded ? (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" />
                    ) : done && degraded ? (
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                    ) : active ? (
                      <span className="relative flex h-3 w-3 shrink-0 items-center justify-center">
                        <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-cyan-400/75 opacity-75" />
                        <span className="relative inline-flex h-2 w-2 rounded-full bg-indigo-600 dark:bg-cyan-400" />
                      </span>
                    ) : (
                      <Clock className="h-3.5 w-3.5 shrink-0 text-slate-400 dark:text-slate-500" />
                    )}
                    <span className="truncate">
                      <span className="mr-1 font-mono text-[10px] opacity-60">{idx + 1}</span>
                      {stage.label}
                    </span>
                  </div>
                  {idx < STAGES.length - 1 && (
                    <span
                      aria-hidden="true"
                      className={cn(
                        'hidden lg:block h-0.5 w-2.5 shrink-0 rounded-full',
                        done && !degraded
                          ? 'bg-emerald-400 dark:bg-emerald-500/70'
                          : done && degraded
                            ? 'bg-amber-400 dark:bg-amber-500/70'
                            : 'bg-slate-200 dark:bg-white/10'
                      )}
                    />
                  )}
                </div>
              );
            })}
          </div>

          {/* Live Telemetry Strip */}
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
            <div className="rounded-xl border border-cyan-200/70 bg-cyan-50/45 px-3.5 py-2.5 dark:border-cyan-500/25 dark:bg-cyan-500/10">
              <div className="text-[10.5px] font-medium uppercase tracking-wide text-cyan-700 dark:text-cyan-300">
                Pages Read
              </div>
              <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                {derived.pagesRead}
                {derived.pagesBlocked > 0 && (
                  <span className="ml-1.5 text-[11px] font-normal text-amber-700 dark:text-amber-300">
                    ({derived.pagesBlocked} blocked)
                  </span>
                )}
              </div>
            </div>
            <div className="rounded-xl border border-emerald-200/70 bg-emerald-50/45 px-3.5 py-2.5 dark:border-emerald-500/25 dark:bg-emerald-500/10">
              <div className="text-[10.5px] font-medium uppercase tracking-wide text-emerald-700 dark:text-emerald-300">
                Claims Verified / Dropped
              </div>
              <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums">
                <span className="text-emerald-700 dark:text-emerald-300">{derived.verified}</span>
                <span className="mx-1 text-slate-300 dark:text-slate-600">/</span>
                <span className="text-amber-700 dark:text-amber-300">{derived.downgraded + derived.dropped}</span>
              </div>
            </div>
            <div className="rounded-xl border border-teal-200/70 bg-teal-50/45 px-3.5 py-2.5 dark:border-teal-500/25 dark:bg-teal-500/10">
              <div className="text-[10.5px] font-medium uppercase tracking-wide text-teal-700 dark:text-teal-300">
                Probes Run
              </div>
              <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-slate-900 dark:text-slate-50">
                {derived.probes.length}
              </div>
            </div>
            <div className="rounded-xl border border-indigo-200/70 bg-indigo-50/45 px-3.5 py-2.5 dark:border-indigo-500/25 dark:bg-indigo-500/10">
              <div className="text-[10.5px] font-medium uppercase tracking-wide text-indigo-700 dark:text-indigo-300">
                Active LLM
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-1.5">
                <Cpu className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" />
                {stats?.llmProvider && stats.llmProvider !== 'none' ? (
                  <span
                    className={cn(
                      'rounded-full border px-2 py-0.5 font-mono text-[11px] font-semibold',
                      stats.fallbackUsed
                        ? 'border-amber-200 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300'
                        : 'border-indigo-200 bg-indigo-50 text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/20 dark:text-indigo-200'
                    )}
                  >
                    {stats.llmProvider === 'groq' ? 'Groq Fallback' : 'Gemini'}
                  </span>
                ) : (
                  <span className="font-mono text-xs text-slate-700 dark:text-slate-200">
                    {activeSpinner ? 'Gemini -> Groq' : 'None'}
                  </span>
                )}
              </div>
            </div>
          </div>

          {/* Early Partial Verdict Card (hidden once terminal card renders) */}
          {derived.partialVerdict && !isTerminal && (
            <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/60 p-4 dark:border-indigo-500/30 dark:bg-indigo-500/10">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold uppercase tracking-wide text-blue-900">
                  <ShieldCheck className="h-4 w-4 text-blue-700" /> Early Partial Verdict
                </span>
                <span className="rounded border border-zinc-200 bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-zinc-900">
                  {AUTH_TYPE_META[derived.partialVerdict.authType]?.label ?? derived.partialVerdict.authType}
                </span>
                <span
                  className={cn(
                    'rounded border px-2 py-0.5 font-mono text-[11px] font-medium',
                    MANAGED_AUTH_STYLES[derived.partialVerdict.managedAuthStatus]
                      ? `${MANAGED_AUTH_STYLES[derived.partialVerdict.managedAuthStatus].bg} ${MANAGED_AUTH_STYLES[derived.partialVerdict.managedAuthStatus].text} ${MANAGED_AUTH_STYLES[derived.partialVerdict.managedAuthStatus].border}`
                      : 'border-zinc-200 bg-white text-zinc-700'
                  )}
                >
                  Composio: {MANAGED_AUTH_STYLES[derived.partialVerdict.managedAuthStatus]?.label ?? derived.partialVerdict.managedAuthStatus}
                </span>
              </div>
              <p className="mt-2 text-xs leading-relaxed text-zinc-700">
                {derived.partialVerdict.note}
              </p>
            </div>
          )}

          {/* Disambiguation Picker */}
          {derived.ambiguity && (
            <div className="rounded-lg border border-violet-200 bg-violet-50/60 p-4">
              <p className="text-sm font-semibold text-violet-950">{derived.ambiguity.message}</p>
              <div className="mt-3 grid gap-2.5 sm:grid-cols-2">
                {derived.ambiguity.candidates.map((cand) => (
                  <button
                    key={cand.slug}
                    type="button"
                    disabled={selectingCandidate}
                    onClick={() => void pickCandidate(cand)}
                    className="flex flex-col items-start rounded-lg border border-violet-200 bg-white p-3.5 text-left transition-colors hover:border-violet-500 hover:bg-violet-50/30 disabled:opacity-50 cursor-pointer"
                  >
                    <span className="text-sm font-semibold text-zinc-950">{cand.name}</span>
                    <span className="mt-0.5 font-mono text-[11px] text-zinc-500">
                      {cand.officialDomain}
                    </span>
                    <span className="mt-1.5 text-xs text-zinc-600">{cand.description}</span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Fallback banner on disconnected / partial / failed */}
          {status === 'running' && streamDisconnected && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-950">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                <div>
                  <p className="font-semibold">Live stream closed before completion</p>
                  <p className="mt-0.5 text-amber-900">
                    The job may still be finishing in the background or have hit a timeout. Check
                    persisted status in Supabase.
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={checkingStatus}
                onClick={() => void syncFromDb()}
                className="inline-flex items-center gap-1.5 rounded-md border border-amber-300 bg-white px-3 py-1.5 font-medium text-amber-950 hover:bg-amber-100/60 cursor-pointer"
              >
                <RefreshCw className={cn('h-3.5 w-3.5', checkingStatus && 'animate-spin')} />
                Check Status
              </button>
            </div>
          )}

          {status === 'partial' && (
            <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-amber-200 bg-amber-50/80 p-4 text-xs text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
              <div className="flex items-start gap-2.5">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <div>
                  <p className="font-semibold">Partial guide saved honestly</p>
                  <p className="mt-0.5 leading-relaxed text-amber-900 dark:text-amber-200/90">
                    Docs were blocked, rate-limited, or hit the run budget; verified findings are
                    saved below and missing details are marked{' '}
                    <code className="rounded bg-amber-100 px-1 font-mono dark:bg-amber-500/20">UNKNOWN</code>{' '}
                    with how to verify.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={retrying}
                  onClick={() => void retryLive()}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-medium text-amber-900 hover:bg-amber-100/70 cursor-pointer dark:border-amber-500/40 dark:bg-[#161B27] dark:text-amber-200"
                >
                  <RefreshCw className={cn('h-3.5 w-3.5', retrying && 'animate-spin')} />
                  Retry live
                </button>
                {targetSlug && (
                  <Link
                    href={`/guide/${encodeURIComponent(targetSlug)}`}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-600 px-3 py-1.5 font-medium text-white hover:bg-amber-700"
                  >
                    Open partial guide <ArrowRight className="h-3.5 w-3.5" />
                  </Link>
                )}
              </div>
            </div>
          )}

          {(status === 'failed' || streamError) && (
            <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border border-rose-200 bg-rose-50/80 p-4 text-xs text-rose-900 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
              <div className="flex items-start gap-2.5">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-600 dark:text-rose-400" />
                <div>
                  <p className="font-semibold">
                    {status === 'failed'
                      ? /429|quota|rate.?limit/i.test(streamError ?? '')
                        ? 'Search or LLM quota exceeded (not cached)'
                        : 'Investigation could not finish'
                      : 'Stream notice'}
                  </p>
                  <p className="mt-0.5">{streamError ?? 'Unknown failure.'}</p>
                  {status === 'failed' && (
                    <div className="mt-2 flex flex-wrap items-center gap-2 text-[11px]">
                      <span className="text-rose-800/80 dark:text-rose-300/80">Explore ready guides:</span>
                      <Link href="/guide/gmail" className="underline hover:text-rose-950 dark:hover:text-white">Gmail</Link>
                      <Link href="/guide/slack" className="underline hover:text-rose-950 dark:hover:text-white">Slack</Link>
                      <Link href="/guide/github" className="underline hover:text-rose-950 dark:hover:text-white">GitHub</Link>
                    </div>
                  )}
                </div>
              </div>
              {status === 'failed' && (
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={retrying}
                    onClick={() => void retryLive()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 font-medium text-white hover:bg-indigo-700 cursor-pointer dark:bg-indigo-500"
                  >
                    <RefreshCw className={cn('h-3.5 w-3.5', retrying && 'animate-spin')} />
                    Retry live
                  </button>
                  <a
                    href="/api/health"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-medium text-rose-700 underline dark:text-rose-300"
                  >
                    /api/health <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              )}
            </div>
          )}

          {/* Non-OAuth Calm Verdict Card */}
          {targetSlug && status === 'completed' && isNonOAuthResult && (
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-xl border border-sky-200 bg-sky-50/75 p-4 dark:border-sky-500/30 dark:bg-sky-500/10">
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-sky-600 dark:text-sky-400" />
                  <span className="text-sm font-semibold text-sky-900 dark:text-sky-200">
                    OAuth is not required for this provider
                  </span>
                </div>
                <p className="max-w-2xl text-xs leading-relaxed text-sky-800 dark:text-sky-200/90">
                  {readyVerdict?.shortCircuitReason ??
                    'This provider does not use standard self-serve OAuth 2.0 app registration. Review the honest short-circuit verdict for next steps.'}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href={`/guide/${encodeURIComponent(targetSlug)}`}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white shadow-xs hover:bg-indigo-700 dark:bg-indigo-500"
                >
                  Open full verdict <ArrowRight className="h-3.5 w-3.5" />
                </Link>
                <Link
                  href="/"
                  className="rounded-lg border border-sky-200 bg-white px-3 py-2 text-xs font-medium text-sky-900 hover:bg-sky-50 dark:border-sky-500/30 dark:bg-[#161B27] dark:text-sky-200"
                >
                  Back to directory
                </Link>
              </div>
            </div>
          )}

          {/* Guide Ready Banner */}
          {targetSlug && (status === 'completed' || status === 'partial') && !isNonOAuthResult && (
            <div className="flex flex-wrap items-center justify-between gap-4 rounded-lg border border-emerald-200 bg-emerald-50 p-4">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-semibold text-emerald-950 dark:text-emerald-200">Readiness Guide Ready</span>
                  {derived.guideReady?.guide.verdictCard.difficulty && (
                    <span
                      className={cn(
                        'rounded border px-2 py-0.5 font-mono text-[10.5px] font-semibold',
                        DIFFICULTY_STYLES[derived.guideReady.guide.verdictCard.difficulty]
                          ? `${DIFFICULTY_STYLES[derived.guideReady.guide.verdictCard.difficulty].bg} ${DIFFICULTY_STYLES[derived.guideReady.guide.verdictCard.difficulty].text} ${DIFFICULTY_STYLES[derived.guideReady.guide.verdictCard.difficulty].border}`
                          : ''
                      )}
                    >
                      {derived.guideReady.guide.verdictCard.difficulty}
                    </span>
                  )}
                  {derived.doneEvent && (
                    <span className="font-mono text-xs tabular-nums text-emerald-800">
                      {formatDuration(derived.doneEvent.durationMs)}
                    </span>
                  )}
                </div>
                {redirectCountdown !== null && !autoRedirectCancelled && (
                  <p className="mt-1 text-xs text-emerald-800 dark:text-emerald-200">
                    Opening guide in {redirectCountdown}s…{' '}
                    <button
                      type="button"
                      onClick={() => setAutoRedirectCancelled(true)}
                      className="font-medium text-emerald-900 underline hover:text-emerald-950 cursor-pointer dark:text-emerald-100 dark:hover:text-white"
                    >
                      stay here
                    </button>
                  </p>
                )}
              </div>
              <Link
                href={`/guide/${encodeURIComponent(targetSlug)}`}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white shadow-sm shadow-indigo-600/20 transition-all hover:bg-indigo-700 active:scale-[0.99] dark:bg-indigo-500 dark:hover:bg-indigo-400"
              >
                Open Guide <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          )}

          {/* Read-Only Probes */}
          {derived.probes.length > 0 && (
            <div>
              <h2 className="font-mono text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500">
                Read-Only Probes Executed
              </h2>
              <div className="mt-2 divide-y divide-zinc-100 rounded-lg border border-zinc-200">
                {derived.probes.map((p, i) => (
                  <div
                    key={`${p.probeType}-${p.url}-${i}`}
                    className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <span className="font-mono font-semibold text-zinc-900">{p.probeType}</span>
                      <span className="mx-2 text-zinc-300">·</span>
                      <span className="break-words text-zinc-600">{p.responseSummary}</span>
                    </div>
                    <span
                      className={cn(
                        'shrink-0 rounded px-2 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums',
                        p.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-zinc-100 text-zinc-600'
                      )}
                    >
                      {p.statusCode ?? 'N/A'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Event Stream Log */}
          {derived.logs.length > 0 && (
            <div>
              <h2 className="font-mono text-[10.5px] font-semibold uppercase tracking-wider text-zinc-500">
                Event Stream Log
              </h2>
              <ul className="mt-2 max-h-60 space-y-1.5 overflow-y-auto rounded-lg border border-zinc-800 bg-zinc-950 p-3 font-mono text-[11.5px] text-zinc-200">
                {derived.logs.map((l) => (
                  <li key={l.id} className="flex gap-2">
                    <span className="shrink-0 tabular-nums text-zinc-500">{l.ts.slice(11, 19)}</span>
                    <span
                      className={
                        l.kind === 'err'
                          ? 'text-rose-400'
                          : l.kind === 'warn'
                            ? 'text-amber-300'
                            : 'text-emerald-400'
                      }
                    >
                      [{l.stage ?? 'job'}]
                    </span>
                    <span className="break-words text-zinc-100">{l.message}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
