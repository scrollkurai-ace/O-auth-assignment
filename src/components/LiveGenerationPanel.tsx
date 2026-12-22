'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Circle,
  ExternalLink,
  FlaskConical,
  Globe,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Square,
  X,
  XCircle,
} from 'lucide-react';
import type {
  AmbiguityCandidate,
  GenerateRequest,
  Guide,
  PipelineStage,
  ProbeRecord,
  SSEEvent,
} from '@/lib/schema';
import { cn, formatDuration, safeUrl } from '@/lib/utils';
import { getAuthTypeMeta, MANAGED_AUTH_STYLES } from './ui-tokens';

const STAGES: Array<{ id: PipelineStage; label: string; short: string }> = [
  { id: 'resolve', label: 'Resolve', short: 'Resolve' },
  { id: 'classify', label: 'Classify', short: 'Classify' },
  { id: 'research', label: 'Research', short: 'Research' },
  { id: 'verify', label: 'Verify', short: 'Verify' },
  { id: 'probe', label: 'Probe', short: 'Probe' },
  { id: 'synthesize', label: 'Synthesize', short: 'Synth' },
  { id: 'publish', label: 'Publish', short: 'Publish' },
];

type StageState = 'pending' | 'active' | 'done' | 'error';

interface LogEntry {
  id: string;
  kind: 'source' | 'probe' | 'info' | 'error';
  text: string;
  ok: boolean;
  url?: string | null;
  detail?: string;
}

interface PartialVerdictData {
  slug: string;
  appName: string;
  authType: string;
  managedAuthStatus: 'available' | 'available_with_limits' | 'not_available' | 'unknown';
  managedAuthSlug: string | null;
  shortCircuited: boolean;
  note: string;
}

export interface LiveGenerationPanelProps {
  request: GenerateRequest;
  runKey?: number;
  onClose?: () => void;
  onGuideReady?: (guide: Guide, cached: boolean) => void;
  onSelectCandidate?: (candidate: AmbiguityCandidate) => void;
  autoNavigate?: boolean;
  className?: string;
}

export function LiveGenerationPanel({
  request,
  runKey = 0,
  onClose,
  onGuideReady,
  onSelectCandidate,
  autoNavigate = false,
  className,
}: LiveGenerationPanelProps) {
  const router = useRouter();
  const abortRef = useRef<AbortController | null>(null);
  const autoNavTimerRef = useRef<number | null>(null);
  const logSeqRef = useRef(0);
  const onGuideReadyRef = useRef(onGuideReady);
  onGuideReadyRef.current = onGuideReady;

  const [status, setStatus] = useState<'streaming' | 'ambiguity' | 'ready' | 'error' | 'cancelled'>(
    'streaming'
  );
  const [stageStates, setStageStates] = useState<Record<PipelineStage, StageState>>({
    resolve: 'pending',
    classify: 'pending',
    research: 'pending',
    verify: 'pending',
    probe: 'pending',
    synthesize: 'pending',
    publish: 'pending',
  });
  const [currentMessage, setCurrentMessage] = useState('Initializing investigation pipeline…');
  const [counts, setCounts] = useState({
    pagesRead: 0,
    pagesBlocked: 0,
    claimsVerified: 0,
    claimsDowngraded: 0,
    claimsDropped: 0,
    probesRun: 0,
  });
  const [partialVerdict, setPartialVerdict] = useState<PartialVerdictData | null>(null);
  const [candidates, setCandidates] = useState<AmbiguityCandidate[]>([]);
  const [ambiguityMsg, setAmbiguityMsg] = useState('');
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [errors, setErrors] = useState<Array<{ message: string; recoverable: boolean }>>([]);
  const [readyGuide, setReadyGuide] = useState<{ slug: string; cached: boolean; partial: boolean } | null>(
    null
  );
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [autoNavCanceled, setAutoNavCanceled] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  const pushLog = useCallback((entry: Omit<LogEntry, 'id'>) => {
    logSeqRef.current += 1;
    const id = `log-${logSeqRef.current}`;
    setLogs((prev) => [{ ...entry, id }, ...prev].slice(0, 40));
  }, []);

  const markStageActive = useCallback((stage: PipelineStage) => {
    const idx = STAGES.findIndex((s) => s.id === stage);
    setStageStates((prev) => {
      const next = { ...prev };
      STAGES.forEach((s, i) => {
        if (i < idx && next[s.id] !== 'error') {
          next[s.id] = 'done';
        } else if (i === idx) {
          next[s.id] = 'active';
        }
      });
      return next;
    });
  }, []);

  const handleEvent = useCallback(
    (evt: SSEEvent) => {
      switch (evt.type) {
        case 'stage_start': {
          markStageActive(evt.stage);
          setCurrentMessage(evt.message);
          pushLog({ kind: 'info', text: `[${evt.stage}] ${evt.message}`, ok: true });
          break;
        }
        case 'stage_progress': {
          markStageActive(evt.stage);
          setCurrentMessage(evt.message);
          if (evt.counts) {
            setCounts((prev) => ({
              pagesRead: evt.counts?.pagesRead ?? prev.pagesRead,
              pagesBlocked: evt.counts?.pagesBlocked ?? prev.pagesBlocked,
              claimsVerified: evt.counts?.claimsVerified ?? evt.counts?.verified ?? prev.claimsVerified,
              claimsDowngraded:
                evt.counts?.claimsDowngraded ?? evt.counts?.downgraded ?? prev.claimsDowngraded,
              claimsDropped: evt.counts?.claimsDropped ?? evt.counts?.dropped ?? prev.claimsDropped,
              probesRun: evt.counts?.probesRun ?? prev.probesRun,
            }));
          }
          break;
        }
        case 'ambiguity': {
          setStatus('ambiguity');
          setCandidates(evt.candidates);
          setAmbiguityMsg(evt.message);
          setCurrentMessage(evt.message);
          setStageStates((prev) => ({ ...prev, resolve: 'active' }));
          break;
        }
        case 'partial_verdict': {
          setPartialVerdict({
            slug: evt.slug,
            appName: evt.appName,
            authType: evt.authType,
            managedAuthStatus: evt.managedAuthStatus,
            managedAuthSlug: evt.managedAuthSlug ?? null,
            shortCircuited: evt.shortCircuited ?? false,
            note: evt.note,
          });
          pushLog({
            kind: 'info',
            text: `Early verdict: ${evt.appName} (${evt.authType})${evt.shortCircuited ? ': short-circuited' : ''}`,
            ok: true,
          });
          break;
        }
        case 'source_fetched': {
          setCounts((prev) => ({
            ...prev,
            pagesRead: evt.ok ? prev.pagesRead + 1 : prev.pagesRead,
            pagesBlocked: !evt.ok ? prev.pagesBlocked + 1 : prev.pagesBlocked,
          }));
          pushLog({
            kind: 'source',
            text: evt.ok ? `Read ${evt.title || evt.url}` : `Blocked: ${evt.title || evt.url}`,
            ok: evt.ok,
            url: evt.url,
            detail: evt.note ?? evt.sourceType,
          });
          break;
        }
        case 'claim_verified': {
          setCounts((prev) => ({
            ...prev,
            claimsVerified: evt.verified,
            claimsDowngraded: evt.downgraded,
            claimsDropped: evt.dropped,
          }));
          pushLog({
            kind: 'info',
            text: `Verified ${evt.verified} · downgraded ${evt.downgraded} · dropped ${evt.dropped}`,
            ok: true,
          });
          break;
        }
        case 'probe_result': {
          const p: ProbeRecord = evt.probe;
          setCounts((prev) => ({ ...prev, probesRun: prev.probesRun + 1 }));
          pushLog({
            kind: 'probe',
            text: `Probe ${p.probeType}: ${p.method} ${p.statusCode !== null ? p.statusCode : 'ERR'}`,
            ok: p.ok,
            url: p.url,
            detail: p.responseSummary,
          });
          break;
        }
        case 'guide_ready': {
          setStageStates({
            resolve: 'done',
            classify: 'done',
            research: 'done',
            verify: 'done',
            probe: 'done',
            synthesize: 'done',
            publish: 'done',
          });
          setStatus('ready');
          setCurrentMessage(
            evt.cached
              ? `Loaded cached guide for ${evt.guide.appName}.`
              : `Published readiness guide for ${evt.guide.appName}.`
          );
          const isPartial = Boolean(evt.guide.verificationLedger.stats.partial);
          setReadyGuide({ slug: evt.slug, cached: evt.cached, partial: isPartial });
          onGuideReadyRef.current?.(evt.guide, evt.cached);
          break;
        }
        case 'error': {
          setErrors((prev) => [...prev, { message: evt.message, recoverable: evt.recoverable }]);
          pushLog({ kind: 'error', text: evt.message, ok: false });
          if (evt.stage) {
            setStageStates((prev) => ({ ...prev, [evt.stage!]: 'error' }));
          }
          if (!evt.recoverable) {
            setStatus('error');
            setCurrentMessage(evt.message);
          }
          break;
        }
        case 'done': {
          setDurationMs(evt.durationMs);
          setStatus((prev) => (prev === 'streaming' ? 'ready' : prev));
          break;
        }
      }
    },
    [markStageActive, pushLog]
  );

  const requestKey = JSON.stringify(request);

  useEffect(() => {
    // Reset panel state for each new request
    setStatus('streaming');
    setStageStates({
      resolve: 'active',
      classify: 'pending',
      research: 'pending',
      verify: 'pending',
      probe: 'pending',
      synthesize: 'pending',
      publish: 'pending',
    });
    setCurrentMessage(`Starting investigation for “${request.query}”…`);
    setCounts({
      pagesRead: 0,
      pagesBlocked: 0,
      claimsVerified: 0,
      claimsDowngraded: 0,
      claimsDropped: 0,
      probesRun: 0,
    });
    setPartialVerdict(null);
    setCandidates([]);
    setAmbiguityMsg('');
    setLogs([]);
    setErrors([]);
    setReadyGuide(null);
    setDurationMs(null);
    setAutoNavCanceled(false);

    let aborted = false;
    const controller = new AbortController();
    abortRef.current = controller;

    // Defer by 1 tick so React StrictMode double-mount cancels before sending a duplicate LLM POST
    const timer = window.setTimeout(async () => {
      if (aborted) return;
      try {
        const res = await fetch('/api/generate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
          body: requestKey,
          signal: controller.signal,
        });

        if (!res.ok) {
          let errText = `Server returned HTTP ${res.status}`;
          try {
            const j = await res.json();
            if (j?.error) errText = String(j.error);
          } catch {
            // keep default error text
          }
          setErrors((prev) => [...prev, { message: errText, recoverable: false }]);
          setStatus('error');
          setCurrentMessage(errText);
          return;
        }

        if (!res.body) {
          throw new Error('Response body is empty: streaming unsupported.');
        }

        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          // Normalize CRLF -> LF for robust SSE boundary splitting
          buffer = buffer.replace(/\r\n/g, '\n');

          let boundaryIdx = buffer.indexOf('\n\n');
          while (boundaryIdx !== -1) {
            const block = buffer.slice(0, boundaryIdx);
            buffer = buffer.slice(boundaryIdx + 2);
            boundaryIdx = buffer.indexOf('\n\n');

            const dataLines = block
              .split('\n')
              .filter((line) => line.startsWith('data:'))
              .map((line) => line.slice(5).trimStart());

            if (dataLines.length === 0) continue;
            const rawJson = dataLines.join('\n').trim();
            if (!rawJson || rawJson === '[DONE]') continue;

            try {
              const parsed = JSON.parse(rawJson) as SSEEvent;
              if (parsed && typeof parsed.type === 'string') {
                handleEvent(parsed);
              }
            } catch {
              pushLog({
                kind: 'error',
                text: 'Received malformed stream chunk (skipped).',
                ok: false,
              });
            }
          }
        }

        // Flush any remaining trailing event without trailing double newline
        const tail = buffer.trim();
        if (tail.startsWith('data:')) {
          const rawTail = tail
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
            .join('\n')
            .trim();
          if (rawTail && rawTail !== '[DONE]') {
            try {
              const parsed = JSON.parse(rawTail) as SSEEvent;
              if (parsed && typeof parsed.type === 'string') {
                handleEvent(parsed);
              }
            } catch {
              // ignore trailing incomplete JSON
            }
          }
        }
      } catch (err) {
        if (controller.signal.aborted) {
          return;
        }
        const msg = err instanceof Error ? err.message : 'Stream connection interrupted.';
        setErrors((prev) => [...prev, { message: msg, recoverable: false }]);
        setStatus('error');
        setCurrentMessage(msg);
      }
    }, 0);

    return () => {
      aborted = true;
      window.clearTimeout(timer);
      controller.abort();
      if (autoNavTimerRef.current) {
        window.clearTimeout(autoNavTimerRef.current);
        autoNavTimerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey, runKey, retryCount]);

  // Brief auto-navigation on Home after full non-partial guide generation
  useEffect(() => {
    if (!autoNavigate || !readyGuide || readyGuide.partial || autoNavCanceled) return;
    autoNavTimerRef.current = window.setTimeout(() => {
      router.push(`/guide/${encodeURIComponent(readyGuide.slug)}`);
    }, 2200);
    return () => {
      if (autoNavTimerRef.current) {
        window.clearTimeout(autoNavTimerRef.current);
        autoNavTimerRef.current = null;
      }
    };
  }, [autoNavigate, readyGuide, autoNavCanceled, router]);

  const handleCancel = () => {
    abortRef.current?.abort();
    setStatus('cancelled');
    setCurrentMessage('Investigation stopped by user.');
  };

  const authMeta = partialVerdict ? getAuthTypeMeta(partialVerdict.authType) : null;
  const managedMeta = partialVerdict
    ? MANAGED_AUTH_STYLES[partialVerdict.managedAuthStatus]
    : null;

  return (
    <section
      aria-live="polite"
      aria-label="Live investigation progress"
      className={cn(
        'overflow-hidden rounded-xl border border-[#E5E7EB] bg-white shadow-sm',
        className
      )}
    >
      {/* Header bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 bg-slate-50/80 px-4 py-3 sm:px-5">
        <div className="flex min-w-0 items-center gap-2.5">
          {status === 'streaming' && (
            <Loader2 className="h-4 w-4 shrink-0 animate-spin text-blue-600" aria-hidden="true" />
          )}
          {status === 'ready' && (
            <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
          )}
          {status === 'ambiguity' && (
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
          )}
          {(status === 'error' || status === 'cancelled') && (
            <XCircle className="h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
          )}
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="truncate text-sm font-semibold text-[#0F172A]">
                {status === 'streaming' && `Investigating ${request.query}`}
                {status === 'ambiguity' && `Select exact provider for “${request.query}”`}
                {status === 'ready' && `Guide ready: ${readyGuide?.slug ?? request.query}`}
                {status === 'error' && `Investigation issue: ${request.query}`}
                {status === 'cancelled' && `Cancelled: ${request.query}`}
              </h3>
              {durationMs !== null && (
                <span className="rounded-full bg-slate-200/70 px-2 py-0.5 font-mono text-[10.5px] text-slate-700">
                  {formatDuration(durationMs)}
                </span>
              )}
              {readyGuide?.cached && (
                <span className="rounded-full border border-blue-200 bg-blue-50 px-2 py-0.5 text-[10.5px] font-medium text-blue-800">
                  Cached
                </span>
              )}
            </div>
            <p className="truncate text-xs text-[#475569]">{currentMessage}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {status === 'streaming' && (
            <button
              type="button"
              onClick={handleCancel}
              className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer"
            >
              <Square className="h-3 w-3" aria-hidden="true" />
              Cancel
            </button>
          )}
          {(status === 'error' || status === 'cancelled') && (
            <button
              type="button"
              onClick={() => setRetryCount((n) => n + 1)}
              className="inline-flex items-center gap-1 rounded-md border border-blue-200 bg-blue-50 px-2.5 py-1 text-xs font-medium text-blue-800 hover:bg-blue-100 cursor-pointer"
            >
              <RefreshCw className="h-3 w-3" aria-hidden="true" />
              Retry
            </button>
          )}
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close live generation panel"
              className="rounded-md p-1 text-slate-400 hover:bg-slate-200/60 hover:text-slate-700 cursor-pointer"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
      </div>

      <div className="space-y-4 p-4 sm:p-5">
        {/* 7-Stage Pipeline Stepper */}
        <div className="overflow-x-auto pb-1">
          <ol className="flex min-w-[540px] items-center justify-between gap-1">
            {STAGES.map((stage, idx) => {
              const st = stageStates[stage.id];
              return (
                <li key={stage.id} className="flex flex-1 items-center gap-1">
                  <div
                    className={cn(
                      'flex flex-1 items-center justify-center gap-1.5 rounded-lg border px-2 py-2 text-[11px] font-medium transition-colors',
                      st === 'done' && 'border-emerald-200 bg-emerald-50 text-emerald-800',
                      st === 'active' &&
                        'border-indigo-400 bg-indigo-50 text-indigo-800 ring-2 ring-indigo-500/25 dark:border-indigo-400/60 dark:bg-indigo-500/15 dark:text-indigo-200 dark:ring-cyan-400/25',
                      st === 'error' && 'border-rose-200 bg-rose-50 text-rose-800',
                      st === 'pending' && 'border-slate-200 bg-slate-50/70 text-slate-500'
                    )}
                  >
                    {st === 'done' && (
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-600" />
                    )}
                    {st === 'active' && (
                      <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-blue-600" />
                    )}
                    {st === 'error' && <XCircle className="h-3.5 w-3.5 shrink-0 text-rose-600" />}
                    {st === 'pending' && (
                      <Circle className="h-3 w-3 shrink-0 text-slate-300" />
                    )}
                    <span className="truncate">{stage.label}</span>
                  </div>
                  {idx < STAGES.length - 1 && (
                    <span
                      aria-hidden="true"
                      className={cn(
                        'h-0.5 w-2 shrink-0 rounded-full',
                        st === 'done' ? 'bg-emerald-300' : 'bg-slate-200'
                      )}
                    />
                  )}
                </li>
              );
            })}
          </ol>
        </div>

        {/* Live Telemetry Counters */}
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
          {[
            { label: 'Pages read', value: counts.pagesRead, tone: 'text-blue-700' },
            { label: 'Pages blocked', value: counts.pagesBlocked, tone: 'text-amber-700' },
            { label: 'Claims verified', value: counts.claimsVerified, tone: 'text-emerald-700' },
            { label: 'Downgraded', value: counts.claimsDowngraded, tone: 'text-violet-700' },
            { label: 'Dropped', value: counts.claimsDropped, tone: 'text-rose-700' },
            { label: 'Probes run', value: counts.probesRun, tone: 'text-teal-700' },
          ].map((stat) => (
            <div
              key={stat.label}
              className="rounded-lg border border-slate-100 bg-slate-50/70 px-3 py-2"
            >
              <div className={cn('font-mono text-base font-semibold tabular-nums', stat.tone)}>
                {stat.value}
              </div>
              <div className="text-[11px] text-slate-500">{stat.label}</div>
            </div>
          ))}
        </div>

        {/* Early Partial Verdict Card */}
        {partialVerdict && authMeta && managedMeta && (
          <div className="rounded-xl border border-blue-200 bg-gradient-to-br from-blue-50/70 via-white to-indigo-50/40 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-blue-600" aria-hidden="true" />
                <span className="text-[11px] font-semibold uppercase tracking-wider text-blue-800">
                  Early Partial Verdict
                </span>
              </div>
              <span className="text-[11px] text-slate-500">
                Full rubric, ladder &amp; citations still assembling…
              </span>
            </div>
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <span className="text-base font-semibold text-[#0F172A]">
                {partialVerdict.appName}
              </span>
              <span
                className={cn(
                  'rounded-full border px-2.5 py-0.5 text-xs font-medium',
                  authMeta.bg,
                  authMeta.text,
                  authMeta.border
                )}
              >
                {authMeta.label}
              </span>
              {partialVerdict.shortCircuited && (
                <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-0.5 text-xs font-medium text-emerald-800">
                  OAuth Short-Circuit
                </span>
              )}
              <span
                className={cn(
                  'rounded-full border px-2.5 py-0.5 text-xs font-medium',
                  managedMeta.bg,
                  managedMeta.text,
                  managedMeta.border
                )}
              >
                Composio: {managedMeta.label}
                {partialVerdict.managedAuthSlug ? ` (${partialVerdict.managedAuthSlug})` : ''}
              </span>
            </div>
            <p className="mt-2 text-xs leading-relaxed text-[#475569]">{partialVerdict.note}</p>
          </div>
        )}

        {/* Ambiguity Candidate Picker */}
        {status === 'ambiguity' && candidates.length > 0 && (
          <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-4 space-y-3">
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
              <div>
                <h4 className="text-sm font-semibold text-amber-950">
                  Multiple matching providers found
                </h4>
                <p className="text-xs text-amber-900/90">{ambiguityMsg}</p>
              </div>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              {candidates.map((cand) => {
                const docsSafe = safeUrl(cand.apiDocsUrl);
                return (
                  <button
                    key={`${cand.slug}-${cand.officialDomain}`}
                    type="button"
                    onClick={() => onSelectCandidate?.(cand)}
                    className="group flex flex-col items-start gap-1 rounded-lg border border-amber-200 bg-white p-3 text-left transition-all hover:border-blue-400 hover:shadow-xs cursor-pointer"
                  >
                    <div className="flex w-full items-center justify-between gap-2">
                      <span className="text-sm font-semibold text-[#0F172A] group-hover:text-blue-700">
                        {cand.name}
                      </span>
                      <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10.5px] text-slate-600">
                        {cand.officialDomain}
                      </span>
                    </div>
                    <p className="text-xs text-[#475569]">{cand.description}</p>
                    {docsSafe && (
                      <span className="mt-0.5 truncate font-mono text-[10px] text-blue-700">
                        {docsSafe}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Honest Error / Partial Warnings */}
        {errors.length > 0 && (
          <div className="space-y-2">
            {errors.map((err, i) => (
              <div
                key={i}
                className={cn(
                  'flex items-start gap-2.5 rounded-lg border p-3 text-xs',
                  err.recoverable
                    ? 'border-amber-200 bg-amber-50 text-amber-950'
                    : 'border-rose-200 bg-rose-50 text-rose-900'
                )}
              >
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="font-medium">{err.recoverable ? 'Partial / Warning' : 'Error'}</p>
                  <p className="leading-relaxed">{err.message}</p>
                  {/GEMINI|API_KEY|key|quota|429|missing/i.test(err.message) && (
                    <p className="text-[11px] opacity-85">
                      Tip: Check <code className="font-mono">GET /api/health</code> to verify{' '}
                      <code className="font-mono">GEMINI_API_KEY</code> configuration, or open one
                      of the pre-built demo guides in the directory.
                    </p>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Guide Ready CTA */}
        {readyGuide && (
          <div className="flex flex-col gap-3 rounded-xl border border-emerald-200 bg-emerald-50/60 p-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-700" aria-hidden="true" />
                <span className="text-sm font-semibold text-emerald-950">
                  {readyGuide.partial
                    ? 'Partial readiness guide published (review open gaps inside)'
                    : 'Readiness guide ready'}
                </span>
              </div>
              {autoNavigate && !readyGuide.partial && !autoNavCanceled && (
                <p className="text-xs text-emerald-800 dark:text-emerald-200">
                  Opening guide automatically…{' '}
                  <button
                    type="button"
                    onClick={() => {
                      setAutoNavCanceled(true);
                      if (autoNavTimerRef.current) {
                        window.clearTimeout(autoNavTimerRef.current);
                      }
                    }}
                    className="font-medium text-emerald-900 underline hover:text-emerald-950 cursor-pointer dark:text-emerald-100 dark:hover:text-white"
                  >
                    Stay here to inspect stream log
                  </button>
                </p>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Link
                href={`/guide/${encodeURIComponent(readyGuide.slug)}`}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white shadow-sm shadow-indigo-600/20 transition-all hover:bg-indigo-700 active:scale-[0.99] dark:bg-indigo-500 dark:hover:bg-indigo-400"
              >
                <span>Open Guide</span>
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Link>
              {status === 'ready' && onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-white px-3 py-2 text-xs font-medium text-emerald-900 hover:bg-emerald-50 cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                  Done
                </button>
              )}
            </div>
          </div>
        )}

        {/* Live Activity Feed */}
        {logs.length > 0 && (
          <div>
            <div className="mb-1.5 flex items-center justify-between">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Live Verification Stream
              </h4>
              <span className="font-mono text-[10.5px] text-slate-400">
                {logs.length} recent events
              </span>
            </div>
            <ul className="max-h-44 space-y-1 overflow-y-auto rounded-lg border border-slate-100 bg-slate-50/60 p-2 font-mono text-[11px]">
              {logs.map((entry) => {
                const safeHref = safeUrl(entry.url);
                return (
                  <li
                    key={entry.id}
                    className="flex items-start gap-2 rounded px-1.5 py-1 text-slate-700"
                  >
                    {entry.kind === 'probe' ? (
                      <FlaskConical
                        className={cn(
                          'mt-0.5 h-3 w-3 shrink-0',
                          entry.ok ? 'text-emerald-600' : 'text-amber-600'
                        )}
                      />
                    ) : entry.kind === 'source' ? (
                      <Globe
                        className={cn(
                          'mt-0.5 h-3 w-3 shrink-0',
                          entry.ok ? 'text-blue-600' : 'text-amber-600'
                        )}
                      />
                    ) : entry.kind === 'error' ? (
                      <XCircle className="mt-0.5 h-3 w-3 shrink-0 text-rose-600" />
                    ) : (
                      <CheckCircle2 className="mt-0.5 h-3 w-3 shrink-0 text-slate-400" />
                    )}
                    <div className="min-w-0 flex-1 break-words">
                      <span className={cn(!entry.ok && 'text-amber-900')}>{entry.text}</span>
                      {entry.detail && (
                        <span className="ml-1.5 text-slate-400">:  {entry.detail}</span>
                      )}
                      {safeHref && (
                        <a
                          href={safeHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="ml-1.5 inline-flex items-center gap-0.5 text-blue-600 hover:underline"
                        >
                          link
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
