'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Play,
  RefreshCw,
  Search,
  SlidersHorizontal,
} from 'lucide-react';
import type { GuidesListResponse, MergedAppEntry } from '@/lib/api-contracts';
import {
  DEFAULT_USE_CASE,
  formatUseCaseLabel,
  type AmbiguityCandidate,
  type GenerateRequest,
  type Guide,
  type UseCaseContext,
} from '@/lib/schema';
import { getEffectiveDisplayAuthType } from '@/lib/rubric';
import { cn, formatDateShort, safeUrl } from '@/lib/utils';
import { ConceptStrip } from './ConceptStrip';
import { LiveGenerationPanel } from './LiveGenerationPanel';
import {
  PROVENANCE_STYLES,
  getAppMonogram,
  getAuthTypeMeta,
  getCategoryAccent,
  getDifficultyStyle,
} from './ui-tokens';

interface HomeDirectoryProps {
  initialData: GuidesListResponse;
}

type StatusFilter = 'all' | 'rated' | 'partial_unrated' | 'not_yet_investigated';

const EXAMPLE_CHIPS = [
  { name: 'Resend', slug: 'resend', hint: 'Live check' },
  { name: 'Instagram', slug: 'instagram', hint: 'Live check' },
  { name: 'Linear', slug: 'linear', hint: 'Live check' },
  { name: 'Clerk', slug: 'clerk', hint: 'Unseeded' },
] as const;

const DOT_COLORS: Record<string, string> = {
  ready: 'bg-emerald-500',
  conditional: 'bg-amber-500',
  blocked: 'bg-rose-500',
  not_applicable: 'bg-zinc-300',
  unknown: 'bg-zinc-300',
};

const DOT_LABELS: Record<string, string> = {
  ready: 'Ready',
  conditional: 'Conditional',
  blocked: 'Blocked',
  not_applicable: 'N/A',
  unknown: 'Unknown',
};

function shortTime(display: string | undefined): string {
  if (!display) return '-';
  if (/not published/i.test(display)) return 'Not published';
  return display.length > 42 ? `${display.slice(0, 40)}...` : display;
}

function provenanceDisplayLabel(status: MergedAppEntry['status']): string {
  if (status === 'human_verified') return 'Human Reviewed';
  if (status === 'agent_generated') return 'Agent Generated';
  return 'Not Yet Investigated';
}

export function HomeDirectory({ initialData }: HomeDirectoryProps) {
  const [data, setData] = useState<GuidesListResponse>(initialData);
  const [query, setQuery] = useState('');
  const [useCase, setUseCase] = useState<UseCaseContext>(DEFAULT_USE_CASE);
  const [showAdvancedUseCase, setShowAdvancedUseCase] = useState(false);

  // Fallback inline SSE state (only used when /api/jobs is unavailable)
  const [activeRequest, setActiveRequest] = useState<GenerateRequest | null>(null);
  const [runNonce, setRunNonce] = useState(0);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [autocompleteOpen, setAutocompleteOpen] = useState(false);
  const panelAnchorRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const commandBoxRef = useRef<HTMLDivElement | null>(null);
  const slashFocusAtRef = useRef<number>(0);

  // Library filters (instant client-side)
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [difficultyFilter, setDifficultyFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  // Global keyboard shortcuts: "/" or Cmd/Ctrl+K focuses command bar; Esc closes dropdown/drawer
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isEditable =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        inputRef.current?.focus();
        setAutocompleteOpen(true);
        return;
      }
      if (e.key === '/' && !isEditable && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        e.stopPropagation();
        slashFocusAtRef.current = Date.now();
        inputRef.current?.focus();
        setAutocompleteOpen(true);
        return;
      }
      if (e.key === 'Escape' || e.code === 'Escape') {
        setAutocompleteOpen(false);
        setShowAdvancedUseCase(false);
        if (document.activeElement === inputRef.current) {
          inputRef.current?.blur();
        }
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.code === 'Escape') {
        setAutocompleteOpen(false);
        setShowAdvancedUseCase(false);
        if (document.activeElement === inputRef.current) {
          inputRef.current?.blur();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('keyup', onKeyUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('keyup', onKeyUp, true);
    };
  }, []);

  // Close autocomplete when clicking outside command bar
  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (commandBoxRef.current && !commandBoxRef.current.contains(e.target as Node)) {
        setAutocompleteOpen(false);
      }
    };
    document.addEventListener('mousedown', onClickOutside);
    return () => document.removeEventListener('mousedown', onClickOutside);
  }, []);

  const scrollToPanel = useCallback(() => {
    window.setTimeout(() => {
      panelAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  }, []);

  const startInvestigation = useCallback(
    async (req: GenerateRequest) => {
      setSubmitError(null);
      setSubmitting(true);
      const normalized: GenerateRequest = {
        ...req,
        useCase: req.useCase ?? {
          ...useCase,
          label: formatUseCaseLabel(useCase),
        },
      };
      try {
        const res = await fetch('/api/jobs', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(normalized),
        });
        if (res.ok) {
          const payload = (await res.json()) as {
            cached?: boolean;
            guideSlug?: string;
            jobId?: string;
          };
          if (payload.cached && payload.guideSlug) {
            window.location.assign(`/guide/${encodeURIComponent(payload.guideSlug)}`);
            return;
          }
          if (payload.jobId) {
            window.location.assign(`/jobs/${encodeURIComponent(payload.jobId)}`);
            return;
          }
        } else if (res.status === 429 || res.status === 400) {
          const errJson = (await res.json().catch(() => ({}))) as { error?: string };
          setSubmitError(errJson.error ?? 'Request rejected. Please try again shortly.');
          setSubmitting(false);
          return;
        }
      } catch {
        // Fallback smoothly to inline SSE endpoint
      } finally {
        setSubmitting(false);
      }
      setActiveRequest(normalized);
      setRunNonce((n) => n + 1);
      scrollToPanel();
    },
    [useCase, scrollToPanel]
  );

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed || submitting) return;
    void startInvestigation({
      query: trimmed,
      refresh: false,
      useCase: { ...useCase, label: formatUseCaseLabel(useCase) },
    });
  };

  const handleChipClick = (name: string, slug: string) => {
    setQuery(name);
    void startInvestigation({
      query: name,
      slug,
      refresh: false,
      useCase: { ...useCase, label: formatUseCaseLabel(useCase) },
    });
  };

  const handleSelectCandidate = useCallback(
    (candidate: AmbiguityCandidate) => {
      void startInvestigation({
        query: candidate.name,
        slug: candidate.slug,
        selectedCandidate: candidate,
        refresh: false,
        useCase: { ...useCase, label: formatUseCaseLabel(useCase) },
      });
    },
    [startInvestigation, useCase]
  );

  const handleGuideReady = useCallback(async (guide: Guide) => {
    setData((prev) => {
      const exists = prev.apps.some((a) => a.slug === guide.slug);
      const nextEntry: MergedAppEntry = {
        slug: guide.slug,
        name: guide.appName,
        category: 'Custom',
        website: guide.verdictCard.canonicalUrl ?? '',
        domain: guide.verdictCard.canonicalUrl
          ? guide.verdictCard.canonicalUrl.replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '')
          : null,
        tier: 'custom',
        status: guide.provenance === 'human_verified' && guide.reviewedBy && guide.reviewedAt
          ? 'human_verified'
          : 'agent_generated',
        authType: getEffectiveDisplayAuthType(guide),
        difficulty: guide.verdictCard.rated ? guide.verdictCard.difficulty : null,
        rated: Boolean(guide.verdictCard.rated && guide.verdictCard.difficulty),
        partial: Boolean(guide.verificationLedger.stats.partial),
        runState: guide.verdictCard.runState ?? (guide.verificationLedger.stats.partial ? 'partial' : 'complete'),
        pagesRead: guide.verificationLedger.stats.pagesRead,
        claimsExtracted: guide.verificationLedger.stats.claimsExtracted,
        useCaseKey: guide.useCaseKey,
        updatedAt: guide.generatedAt,
        ladderPreview: guide.verdictCard.ladder.map((r) => ({
          id: r.id,
          label: r.id.slice(0, 2),
          status: r.status,
        })),
        handsOnPreview: guide.verdictCard.timeModel.handsOnEffort.display,
        waitPreview: guide.verdictCard.timeModel.providerReviewWait.display,
      };
      const nextApps: MergedAppEntry[] = exists
        ? prev.apps.map((a) =>
            a.slug === guide.slug ? { ...a, ...nextEntry, category: a.category, tier: a.tier } : a
          )
        : [nextEntry, ...prev.apps];
      return {
        apps: nextApps,
        counts: {
          total: nextApps.length,
          rated: nextApps.filter(
            (a) => a.status !== 'not_yet_investigated' && a.rated === true && a.runState === 'complete'
          ).length,
          partialOrUnrated: nextApps.filter(
            (a) =>
              a.status !== 'not_yet_investigated' &&
              a.runState !== 'failed' &&
              !(a.rated === true && a.runState === 'complete')
          ).length,
          failed: nextApps.filter((a) => a.status !== 'not_yet_investigated' && a.runState === 'failed').length,
          humanVerified: nextApps.filter((a) => a.status === 'human_verified').length,
          agentGenerated: nextApps.filter((a) => a.status === 'agent_generated').length,
          notYetInvestigated: nextApps.filter((a) => a.status === 'not_yet_investigated').length,
        },
      };
    });

    try {
      const res = await fetch('/api/guides');
      if (res.ok) {
        const refreshed = (await res.json()) as GuidesListResponse;
        setData(refreshed);
      }
    } catch {
      // keep optimistic state
    }
  }, []);

  const demoApps = useMemo(() => data.apps.filter((a) => a.tier === 'demo'), [data.apps]);
  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const a of data.apps) set.add(a.category);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [data.apps]);

  const ratedCount = data.counts.rated;
  const partialOrUnratedCount = data.counts.partialOrUnrated + data.counts.failed;

  const activeFilterCount =
    (searchTerm.trim() ? 1 : 0) +
    (categoryFilter !== 'all' ? 1 : 0) +
    (difficultyFilter !== 'all' ? 1 : 0) +
    (statusFilter !== 'all' ? 1 : 0);

  const resetAllFilters = () => {
    setSearchTerm('');
    setCategoryFilter('all');
    setDifficultyFilter('all');
    setStatusFilter('all');
  };

  const autocompleteMatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const normalizedUrlHost = q
      .replace(/^https?:\/\//, '')
      .replace(/^www\./, '')
      .split('/')[0];
    const scored = data.apps
      .map((app) => {
        const name = app.name.toLowerCase();
        const slug = app.slug.toLowerCase();
        const host = (app.website ?? '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/$/, '');
        let score = 0;
        if (name === q || slug === q || (normalizedUrlHost && host === normalizedUrlHost)) score = 100;
        else if (name.startsWith(q) || slug.startsWith(q)) score = 80;
        else if (name.includes(q) || slug.includes(q) || (normalizedUrlHost && host.includes(normalizedUrlHost))) score = 50;
        else if (app.category.toLowerCase().includes(q)) score = 20;
        return { app, score };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score || a.app.name.localeCompare(b.app.name))
      .slice(0, 6)
      .map((x) => x.app);
    return scored;
  }, [data.apps, query]);

  const hasExactAutocompleteMatch = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return false;
    return autocompleteMatches.some(
      (a) => a.name.toLowerCase() === q || a.slug.toLowerCase() === q
    );
  }, [autocompleteMatches, query]);

  const filteredApps = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return data.apps.filter((app) => {
      if (
        statusFilter === 'rated' &&
        !(app.status !== 'not_yet_investigated' && app.rated === true && app.runState === 'complete')
      ) {
        return false;
      }
      if (
        statusFilter === 'partial_unrated' &&
        !(
          app.status !== 'not_yet_investigated' &&
          !(app.rated === true && app.runState === 'complete')
        )
      ) {
        return false;
      }
      if (statusFilter === 'not_yet_investigated' && app.status !== 'not_yet_investigated') {
        return false;
      }
      if (categoryFilter !== 'all' && app.category !== categoryFilter) return false;
      if (difficultyFilter !== 'all' && app.difficulty !== difficultyFilter) return false;
      if (!q) return true;
      return (
        app.name.toLowerCase().includes(q) ||
        app.slug.toLowerCase().includes(q) ||
        app.category.toLowerCase().includes(q) ||
        (app.shortNote ?? '').toLowerCase().includes(q)
      );
    });
  }, [data.apps, searchTerm, categoryFilter, difficultyFilter, statusFilter]);

  const updateUseCase = (patch: Partial<UseCaseContext>) => {
    setUseCase((prev) => {
      const next = { ...prev, ...patch };
      next.label = formatUseCaseLabel(next);
      return next;
    });
  };

  const triggerRowInvestigation = (app: MergedAppEntry) => {
    setQuery(app.name);
    void startInvestigation({
      query: app.name,
      slug: app.slug,
      refresh: false,
      useCase: { ...useCase, label: formatUseCaseLabel(useCase) },
    });
  };

  return (
    <div className="relative">
      {/* Subtle atmospheric hero glow + fading dot-grid */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[440px] overflow-hidden"
      >
        <div className="hero-dot-grid absolute inset-0 opacity-80" />
        <div className="absolute inset-0 bg-gradient-to-b from-indigo-500/10 via-cyan-500/5 to-transparent dark:from-indigo-500/20 dark:via-cyan-500/10 dark:to-transparent" />
        <div className="absolute left-1/2 top-[-140px] h-[340px] w-[760px] -translate-x-1/2 rounded-full bg-gradient-to-r from-indigo-500/15 via-cyan-400/12 to-violet-500/10 blur-3xl dark:from-indigo-500/25 dark:via-cyan-400/15 dark:to-violet-500/20" />
      </div>

    <div className="mx-auto max-w-7xl space-y-10 px-4 py-8 sm:px-6 lg:px-8">
      {/* Command-Bar Hero */}
      <section
        id="investigate"
        className="rounded-2xl border border-slate-200/80 bg-white/90 p-6 shadow-sm backdrop-blur-sm sm:p-8 dark:border-white/10 dark:bg-[#11141D]/90 dark:ring-1 dark:ring-inset dark:ring-white/5"
      >
        <div className="max-w-3xl">
          <div className="mb-3 flex flex-wrap items-center gap-2 font-mono text-[11px] text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-teal-200/80 bg-teal-50/80 px-2.5 py-0.5 font-medium text-teal-700 dark:border-teal-500/30 dark:bg-teal-500/15 dark:text-teal-300">
              <span className="h-1.5 w-1.5 rounded-full bg-teal-500 dark:bg-teal-400 animate-pulse" />
              SSRF-hardened read-only probes
            </span>
            <span className="text-slate-300 dark:text-slate-600">/</span>
            <span>Deterministic rubric</span>
            <span className="text-slate-300 dark:text-slate-600">/</span>
            <span>Excerpt matching + probes</span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900 sm:text-[34px] sm:leading-[1.15] dark:text-slate-50">
            Know what it takes to ship any OAuth integration:{' '}
            <span className="text-indigo-600 dark:text-indigo-400">before writing a line of code.</span>
          </h1>
          <p className="mt-2.5 text-sm leading-relaxed text-slate-600 dark:text-slate-300">
            Submit any SaaS app or developer URL. Get an evidence-tagged L1-L4 readiness ladder,
            three separate time estimates, deterministic rubric gates, and copy-ready drafts.
          </p>
        </div>

        <form onSubmit={handleFormSubmit} className="mt-6 space-y-3">
          <div ref={commandBoxRef} className="relative">
            <div className="flex flex-col gap-2.5 sm:flex-row">
              <label htmlFor="investigate-input" className="sr-only">
                App name or URL
              </label>
              <div className="relative flex-1 rounded-xl border border-slate-200/90 bg-slate-50/70 transition-all duration-150 focus-within:border-indigo-500 focus-within:bg-white focus-within:ring-2 focus-within:ring-indigo-500/25 dark:border-white/10 dark:bg-[#0C0F17] dark:focus-within:border-indigo-400 dark:focus-within:bg-[#141824] dark:focus-within:ring-indigo-500/30">
                <Search
                  className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400 dark:text-slate-500"
                  aria-hidden="true"
                />
                <input
                  ref={inputRef}
                  id="investigate-input"
                  type="text"
                  autoComplete="off"
                  value={query}
                  onFocus={() => setAutocompleteOpen(true)}
                  onChange={(e) => {
                    const next = e.target.value;
                    // Guard against browsers that still insert "/" right after global slash focus
                    if (next === '/' && Date.now() - slashFocusAtRef.current < 150) {
                      setQuery('');
                      return;
                    }
                    setQuery(next);
                    setAutocompleteOpen(true);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' || e.code === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      setAutocompleteOpen(false);
                      inputRef.current?.blur();
                    }
                  }}
                  placeholder="App name or URL (e.g. Linear)"
                  aria-expanded={autocompleteOpen && query.trim().length > 0}
                  aria-controls="command-autocomplete"
                  className="w-full rounded-xl bg-transparent py-2.5 pl-10 pr-16 font-mono text-sm text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
                />
                <div className="pointer-events-none absolute right-2.5 top-1/2 hidden -translate-y-1/2 items-center gap-1 sm:inline-flex">
                  <kbd className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-500 shadow-2xs dark:border-white/15 dark:bg-[#1B2232] dark:text-slate-400">
                    /
                  </kbd>
                  <kbd className="rounded border border-slate-200 bg-white px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-500 shadow-2xs dark:border-white/15 dark:bg-[#1B2232] dark:text-slate-400">
                    ⌘K
                  </kbd>
                </div>
              </div>
              <button
                type="submit"
                disabled={!query.trim() || submitting}
                className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-medium text-white shadow-sm shadow-indigo-600/25 transition-all duration-150 ease-out hover:bg-indigo-700 active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer dark:bg-indigo-500 dark:shadow-indigo-500/25 dark:hover:bg-indigo-400 dark:focus-visible:ring-offset-[#11141D]"
              >
                <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
                <span>{submitting ? 'Starting…' : 'Investigate'}</span>
              </button>
            </div>

            {/* Instant Autocomplete Dropdown against existing directory */}
            {autocompleteOpen && query.trim().length > 0 && (
              <div
                id="command-autocomplete"
                role="listbox"
                aria-label="Matching apps"
                className="absolute left-0 right-0 top-full z-30 mt-2 overflow-hidden rounded-xl border border-slate-200/90 bg-white shadow-xl dark:border-white/15 dark:bg-[#11141D] dark:ring-1 dark:ring-inset dark:ring-white/5"
              >
                {autocompleteMatches.length > 0 && (
                  <ul className="divide-y divide-slate-100 dark:divide-white/[0.07]">
                    {autocompleteMatches.map((app) => {
                      const investigated = app.status !== 'not_yet_investigated';
                      const diffStyle = getDifficultyStyle(app.difficulty ?? undefined);
                      const catAccent = getCategoryAccent(app.category);
                      return (
                        <li
                          key={app.slug}
                          role="option"
                          aria-selected={false}
                          className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-xs transition-colors hover:bg-indigo-50/50 dark:hover:bg-indigo-500/10"
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span
                              aria-hidden="true"
                              className={cn(
                                'flex h-7 w-7 shrink-0 items-center justify-center rounded-md border font-mono text-[11px] font-semibold',
                                catAccent.avatar
                              )}
                            >
                              {getAppMonogram(app.name)}
                            </span>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="truncate font-semibold text-slate-900 dark:text-slate-100">
                                  {app.name}
                                </span>
                                {investigated && app.difficulty && (
                                  <span
                                    className={cn(
                                      'rounded-full border px-1.5 py-0.5 font-mono text-[9.5px] font-semibold',
                                      diffStyle.bg,
                                      diffStyle.text,
                                      diffStyle.border
                                    )}
                                  >
                                    {app.difficulty}
                                  </span>
                                )}
                              </div>
                              <div className="flex items-center gap-1.5 text-[10.5px] text-slate-500 dark:text-slate-400">
                                <span className={cn('h-1.5 w-1.5 rounded-full', catAccent.dot)} />
                                <span>{app.category}</span>
                                <span>·</span>
                                <span>{investigated ? 'Saved guide ready' : 'Not yet investigated'}</span>
                              </div>
                            </div>
                          </div>

                          <div className="flex shrink-0 items-center gap-1.5">
                            {investigated ? (
                              <>
                                <Link
                                  href={`/guide/${encodeURIComponent(app.slug)}`}
                                  onClick={() => setAutocompleteOpen(false)}
                                  className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1.5 text-[11px] font-medium text-white transition-colors hover:bg-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 dark:bg-indigo-500 dark:hover:bg-indigo-400"
                                >
                                  Open guide
                                  <ArrowUpRight className="h-3 w-3" />
                                </Link>
                                <button
                                  type="button"
                                  disabled={submitting}
                                  onClick={() => {
                                    setAutocompleteOpen(false);
                                    void startInvestigation({
                                      query: app.name,
                                      slug: app.slug,
                                      refresh: true,
                                      useCase: { ...useCase, label: formatUseCaseLabel(useCase) },
                                    });
                                  }}
                                  title="Run a fresh live investigation"
                                  className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1.5 text-[11px] font-medium text-slate-600 transition-colors hover:border-indigo-300 hover:text-indigo-700 cursor-pointer dark:border-white/10 dark:bg-[#161B27] dark:text-slate-300 dark:hover:border-indigo-500/40 dark:hover:text-indigo-300"
                                >
                                  <RefreshCw className="h-3 w-3" />
                                  Re-run live
                                </button>
                              </>
                            ) : (
                              <button
                                type="button"
                                disabled={submitting}
                                onClick={() => {
                                  setAutocompleteOpen(false);
                                  triggerRowInvestigation(app);
                                }}
                                className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2.5 py-1.5 text-[11px] font-medium text-white transition-colors hover:bg-indigo-700 cursor-pointer dark:bg-indigo-500 dark:hover:bg-indigo-400"
                              >
                                <Play className="h-2.5 w-2.5 fill-current" />
                                Investigate live
                              </button>
                            )}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}

                {!hasExactAutocompleteMatch && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      const trimmed = query.trim();
                      if (!trimmed) return;
                      setAutocompleteOpen(false);
                      void startInvestigation({
                        query: trimmed,
                        refresh: false,
                        useCase: { ...useCase, label: formatUseCaseLabel(useCase) },
                      });
                    }}
                    className={cn(
                      'flex w-full items-center justify-between gap-3 px-3.5 py-3 text-left text-xs transition-colors hover:bg-indigo-50/70 cursor-pointer dark:hover:bg-indigo-500/15',
                      autocompleteMatches.length > 0 && 'border-t border-slate-100 bg-slate-50/60 dark:border-white/10 dark:bg-[#161B27]'
                    )}
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-indigo-50 text-indigo-600 dark:bg-indigo-500/20 dark:text-indigo-300">
                        <Play className="h-3 w-3 fill-current" />
                      </span>
                      <div className="min-w-0">
                        <p className="truncate font-semibold text-slate-900 dark:text-slate-100">
                          Investigate &ldquo;{query.trim()}&rdquo; live
                        </p>
                        <p className="text-[10.5px] text-slate-500 dark:text-slate-400">
                          Runs real docs fetch, verification, and read-only probes (approx. 15-45s)
                        </p>
                      </div>
                    </div>
                    <ArrowRight className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
                  </button>
                )}
              </div>
            )}
          </div>

          {/* One-click Example Chips + Compact Use-Case Selector */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-0.5">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="mr-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">Try live:</span>
              {EXAMPLE_CHIPS.map((chip) => (
                <button
                  key={chip.slug}
                  type="button"
                  disabled={submitting}
                  onClick={() => handleChipClick(chip.name, chip.slug)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-slate-200/90 bg-slate-50 px-3 py-1 text-xs font-medium text-slate-700 transition-all duration-150 ease-out hover:border-indigo-300 hover:bg-indigo-50/80 hover:text-indigo-700 active:scale-[0.98] disabled:opacity-50 cursor-pointer dark:border-white/10 dark:bg-[#181D2B] dark:text-slate-200 dark:hover:border-indigo-500/40 dark:hover:bg-indigo-500/15 dark:hover:text-indigo-200"
                >
                  <span>{chip.name}</span>
                  <span className="font-mono text-[10px] text-slate-400 dark:text-slate-400">{chip.hint}</span>
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setShowAdvancedUseCase((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 transition-colors duration-150 hover:border-indigo-300 hover:bg-indigo-50/50 hover:text-indigo-700 cursor-pointer dark:border-white/10 dark:bg-[#161B27] dark:text-slate-300 dark:hover:border-indigo-500/40 dark:hover:bg-indigo-500/15 dark:hover:text-indigo-200"
            >
              <SlidersHorizontal className="h-3 w-3 text-indigo-500 dark:text-indigo-400" aria-hidden="true" />
              <span>
                {useCase.audience === 'public' ? 'Public' : 'Internal'} ·{' '}
                {useCase.scopeTier === 'narrow' ? 'Narrow' : 'Restricted'}
              </span>
              {showAdvancedUseCase ? (
                <ChevronUp className="h-3 w-3" />
              ) : (
                <ChevronDown className="h-3 w-3" />
              )}
            </button>
          </div>

          {showAdvancedUseCase && (
            <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200/80 bg-slate-50/80 p-3.5 sm:grid-cols-2 lg:grid-cols-4 text-xs dark:border-white/10 dark:bg-[#161B27]">
              <div className="space-y-1.5">
                <span className="block font-medium text-slate-600 dark:text-slate-300">Audience</span>
                <div className="inline-flex w-full rounded-lg border border-slate-200/80 bg-white p-0.5 dark:border-white/10 dark:bg-[#0E121B]">
                  {(['public', 'internal'] as const).map((aud) => (
                    <button
                      key={aud}
                      type="button"
                      onClick={() => updateUseCase({ audience: aud })}
                      className={cn(
                        'flex-1 rounded-md px-2 py-1 text-[11px] font-medium transition-all duration-150 cursor-pointer',
                        useCase.audience === aud
                          ? 'bg-indigo-600 text-white shadow-2xs dark:bg-indigo-500'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                      )}
                    >
                      {aud === 'public' ? 'Public' : 'Internal'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-1.5">
                <span className="block font-medium text-slate-600 dark:text-slate-300">Scope tier</span>
                <div className="inline-flex w-full rounded-lg border border-slate-200/80 bg-white p-0.5 dark:border-white/10 dark:bg-[#0E121B]">
                  {(['narrow', 'restricted'] as const).map((tier) => (
                    <button
                      key={tier}
                      type="button"
                      onClick={() => updateUseCase({ scopeTier: tier })}
                      className={cn(
                        'flex-1 rounded-md px-2 py-1 text-[11px] font-medium transition-all duration-150 cursor-pointer',
                        useCase.scopeTier === tier
                          ? 'bg-indigo-600 text-white shadow-2xs dark:bg-indigo-500'
                          : 'text-slate-600 hover:text-slate-900 dark:text-slate-400 dark:hover:text-slate-100'
                      )}
                    >
                      {tier === 'narrow' ? 'Narrow' : 'Restricted'}
                    </button>
                  ))}
                </div>
              </div>

              <label className="space-y-1.5">
                <span className="block font-medium text-slate-600 dark:text-slate-300">App type</span>
                <select
                  value={useCase.appType}
                  onChange={(e) =>
                    updateUseCase({ appType: e.target.value as UseCaseContext['appType'] })
                  }
                  className="w-full rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0E121B] dark:text-slate-100"
                >
                  <option value="ai_agent">AI agent</option>
                  <option value="saas_web">SaaS web app</option>
                  <option value="cli_desktop">CLI / desktop app</option>
                </select>
              </label>

              <label className="space-y-1.5">
                <span className="block font-medium text-slate-600 dark:text-slate-300">Token storage</span>
                <select
                  value={useCase.tokenStorage}
                  onChange={(e) =>
                    updateUseCase({
                      tokenStorage: e.target.value as UseCaseContext['tokenStorage'],
                    })
                  }
                  className="w-full rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-indigo-500 focus:outline-none dark:border-white/10 dark:bg-[#0E121B] dark:text-slate-100"
                >
                  <option value="server_side">Server-side</option>
                  <option value="client_side">Client-side</option>
                </select>
              </label>
            </div>
          )}

          {submitError && (
            <p
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-300"
            >
              {submitError}
            </p>
          )}
        </form>
      </section>

      {/* Inline fallback SSE panel if /api/jobs was unreachable */}
      <div ref={panelAnchorRef}>
        {activeRequest && (
          <LiveGenerationPanel
            request={activeRequest}
            runKey={runNonce}
            autoNavigate
            onClose={() => setActiveRequest(null)}
            onGuideReady={(g) => void handleGuideReady(g)}
            onSelectCandidate={handleSelectCandidate}
          />
        )}
      </div>

      {/* Curated Demo Grid */}
      <section aria-labelledby="demo-guides-heading" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2
              id="demo-guides-heading"
              className="text-base font-semibold tracking-tight text-zinc-950"
            >
              Curated Demo Guides
            </h2>
            <p className="text-xs text-zinc-600">
              All 5 deterministic difficulty tiers: restricted scopes, marketplace review, OAuth
              vs. GitHub App, partner gates, and API-key short-circuits.
            </p>
          </div>
          <span className="font-mono text-xs tabular-nums text-zinc-500">
            {demoApps.length} reference guides
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {demoApps.map((app) => {
            const prov = PROVENANCE_STYLES[app.status];
            const diffStyle = getDifficultyStyle(app.difficulty ?? undefined);
            const authMeta = app.authType ? getAuthTypeMeta(app.authType) : null;
            const catAccent = getCategoryAccent(app.category);
            const investigated = app.status !== 'not_yet_investigated';

            const cardContent = (
              <>
                <span
                  aria-hidden="true"
                  className={cn('absolute inset-x-0 top-0 h-[2px]', diffStyle.topBar)}
                />
                <div className="flex items-start justify-between gap-2">
                  <span
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium',
                      prov.bg,
                      prov.text,
                      prov.border
                    )}
                  >
                    <span className={cn('h-1.5 w-1.5 rounded-full', prov.dot)} />
                    {provenanceDisplayLabel(app.status)}
                  </span>
                  <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-slate-400 transition-all duration-150 group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-indigo-600 dark:group-hover:text-indigo-400" />
                </div>

                <div className="mt-3 flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span
                      aria-hidden="true"
                      className={cn(
                        'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border font-mono text-xs font-semibold',
                        catAccent.avatar
                      )}
                    >
                      {getAppMonogram(app.name)}
                    </span>
                    <h3 className="truncate text-sm font-semibold text-slate-900 transition-colors group-hover:text-indigo-700 dark:text-slate-100 dark:group-hover:text-indigo-300">
                      {app.name}
                    </h3>
                  </div>
                  {app.difficulty ? (
                    <span
                      className={cn(
                        'shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold',
                        diffStyle.bg,
                        diffStyle.text,
                        diffStyle.border
                      )}
                    >
                      {app.difficulty}
                    </span>
                  ) : (
                    <span className="shrink-0 rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[10px] text-slate-500 dark:border-white/10 dark:bg-white/5 dark:text-slate-400">
                      Not rated
                    </span>
                  )}
                </div>

                <p className="mt-1.5 flex items-center gap-1.5 font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
                  <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', catAccent.dot)} />
                  <span className="truncate">
                    {app.category}
                    {authMeta ? ` · ${authMeta.shortLabel}` : ''}
                  </span>
                </p>

                {app.shortNote && (
                  <p className="mt-2 flex-1 text-xs leading-snug text-slate-600 dark:text-slate-300">{app.shortNote}</p>
                )}

                {/* Mini 4-dot L1-L4 Readiness Indicator */}
                {app.ladderPreview && app.ladderPreview.length === 4 && (
                  <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2.5 dark:border-white/10">
                    <span className="font-mono text-[10px] uppercase tracking-wide text-slate-400 dark:text-slate-500">
                      L1-L4
                    </span>
                    <div className="flex items-center gap-1.5" aria-label="Readiness ladder preview">
                      {app.ladderPreview.map((r) => (
                        <span
                          key={r.id}
                          title={`${r.id}: ${DOT_LABELS[r.status ?? 'unknown'] ?? r.status ?? 'Unknown'}`}
                          className="inline-flex items-center gap-0.5 font-mono text-[9.5px] text-slate-500 dark:text-slate-400"
                        >
                          <span
                            className={cn(
                              'h-2 w-2 rounded-full ring-1 ring-inset ring-black/10 dark:ring-white/15',
                              DOT_COLORS[r.status ?? 'unknown'] ?? 'bg-slate-300'
                            )}
                          />
                          {r.label}
                        </span>
                      ))}
                    </div>
                  </div>
                )}

                {/* Hands-on vs Wait Time Preview */}
                {(app.handsOnPreview || app.waitPreview) && (
                  <div className="mt-2 grid grid-cols-2 gap-1.5 border-t border-slate-100 pt-2 text-[10.5px] dark:border-white/10">
                    <div className="min-w-0">
                      <span className="block text-[9.5px] uppercase tracking-wide text-slate-400 dark:text-slate-500">
                        Setup
                      </span>
                      <span
                        title={app.handsOnPreview ?? 'Not published'}
                        className="block line-clamp-2 font-mono leading-tight tabular-nums text-slate-700 dark:text-slate-200"
                      >
                        {shortTime(app.handsOnPreview ?? undefined)}
                      </span>
                    </div>
                    <div className="min-w-0">
                      <span className="block text-[9.5px] uppercase tracking-wide text-slate-400 dark:text-slate-500">
                        Wait
                      </span>
                      <span
                        title={app.waitPreview ?? 'Not published'}
                        className="block line-clamp-2 font-mono leading-tight tabular-nums text-slate-700 dark:text-slate-200"
                      >
                        {shortTime(app.waitPreview ?? undefined)}
                      </span>
                    </div>
                  </div>
                )}
              </>
            );

            if (investigated) {
              return (
                <Link
                  key={app.slug}
                  href={`/guide/${encodeURIComponent(app.slug)}`}
                  className="group relative flex flex-col overflow-hidden rounded-xl border border-slate-200/80 bg-white p-4 shadow-sm transition-all duration-150 ease-out hover:-translate-y-0.5 hover:border-indigo-300 hover:shadow-md dark:border-white/10 dark:bg-[#11141D] dark:ring-1 dark:ring-inset dark:ring-white/5 dark:hover:border-indigo-500/40"
                >
                  {cardContent}
                </Link>
              );
            }

            return (
              <button
                key={app.slug}
                type="button"
                onClick={() => triggerRowInvestigation(app)}
                className="group relative flex flex-col overflow-hidden rounded-xl border border-dashed border-slate-300 bg-white p-4 text-left shadow-2xs transition-all duration-150 ease-out hover:-translate-y-0.5 hover:border-indigo-400 hover:shadow-md cursor-pointer dark:border-white/15 dark:bg-[#11141D] dark:hover:border-indigo-500/50"
              >
                {cardContent}
              </button>
            );
          })}
        </div>
      </section>

      {/* 4-Concept Mental Model Strip */}
      <ConceptStrip />

      {/* 100-App Directory Table */}
      <section id="library" aria-labelledby="library-heading" className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2
              id="library-heading"
              className="text-base font-semibold tracking-tight text-zinc-950"
            >
              App Readiness Directory
            </h2>
            <p className="text-xs text-zinc-600">
              <span className="font-mono tabular-nums">{data.counts.total}</span> tracked apps: click any uninvestigated row to start a resumable live run.
            </p>
          </div>

          <div
            className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 pb-0.5 shrink-0"
            role="tablist"
            aria-label="Filter directory status"
          >
            {(
              [
                { id: 'all', label: 'All', count: data.counts.total },
                { id: 'rated', label: 'Rated Guides', count: ratedCount },
                { id: 'partial_unrated', label: 'Partial / Unrated', count: partialOrUnratedCount },
                {
                  id: 'not_yet_investigated',
                  label: 'Not Yet Investigated',
                  count: data.counts.notYetInvestigated,
                },
              ] as const
            ).map((pill) => {
              const active = statusFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setStatusFilter(pill.id)}
                  className={cn(
                    'inline-flex min-h-[38px] sm:min-h-0 shrink-0 whitespace-nowrap items-center gap-1.5 rounded-lg border px-2.5 py-1.5 sm:py-1 text-[11px] sm:text-xs font-medium transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60',
                    active
                      ? 'border-indigo-600 bg-indigo-600 text-white shadow-xs shadow-indigo-600/20 dark:border-indigo-500 dark:bg-indigo-500 dark:text-white'
                      : 'border-slate-200/90 bg-white text-slate-600 hover:border-indigo-300 hover:text-indigo-700 dark:border-white/10 dark:bg-[#11141D] dark:text-slate-300 dark:hover:border-indigo-500/40 dark:hover:text-indigo-300'
                  )}
                >
                  <span>{pill.label}</span>
                  <span
                    className={cn(
                      'rounded px-1.5 py-0.5 font-mono text-[10px] leading-none tabular-nums',
                      active
                        ? 'bg-white/20 text-white'
                        : 'bg-slate-100 text-slate-600 dark:bg-white/10 dark:text-slate-300'
                    )}
                  >
                    {pill.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Search + Category + Difficulty Filters */}
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-zinc-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Filter apps by name or slug…"
              aria-label="Filter app directory"
              className="w-full rounded-lg border border-slate-200/90 bg-white py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-indigo-500 focus:ring-2 focus:ring-indigo-500/20 focus:outline-none dark:border-white/10 dark:bg-[#11141D] dark:text-slate-100 dark:placeholder:text-slate-500 dark:focus:border-indigo-400"
            />
          </div>
          <label htmlFor="category-filter" className="sr-only">
            Filter by category
          </label>
          <select
            id="category-filter"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="rounded-lg border border-slate-200/90 bg-white px-3 py-2 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none sm:w-44 dark:border-white/10 dark:bg-[#11141D] dark:text-slate-100 dark:focus:border-indigo-400"
          >
            <option value="all">All categories ({categories.length})</option>
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>
          <label htmlFor="difficulty-filter" className="sr-only">
            Filter by difficulty
          </label>
          <select
            id="difficulty-filter"
            value={difficultyFilter}
            onChange={(e) => setDifficultyFilter(e.target.value)}
            className="rounded-lg border border-slate-200/90 bg-white px-3 py-2 text-xs text-slate-800 focus:border-indigo-500 focus:outline-none sm:w-40 dark:border-white/10 dark:bg-[#11141D] dark:text-slate-100 dark:focus:border-indigo-400"
          >
            <option value="all">All difficulties</option>
            {(['Instant', 'Easy', 'Moderate', 'Hard', 'Gated'] as const).map((tier) => (
              <option key={tier} value={tier}>
                {tier}
              </option>
            ))}
          </select>
        </div>

        {/* Active Filter Feedback Bar */}
        {activeFilterCount > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200/70 bg-indigo-50/50 px-3 py-1.5 text-xs dark:border-indigo-500/25 dark:bg-indigo-500/10">
            <span className="inline-flex items-center gap-2 text-indigo-800 dark:text-indigo-200">
              <span className="rounded-full bg-indigo-600 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-white dark:bg-indigo-500">
                {activeFilterCount} active
              </span>
              <span>
                Showing <strong className="font-mono tabular-nums">{filteredApps.length}</strong> of{' '}
                <strong className="font-mono tabular-nums">{data.counts.total}</strong> apps
              </span>
            </span>
            <button
              type="button"
              onClick={resetAllFilters}
              className="font-medium text-indigo-700 underline hover:text-indigo-900 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 dark:text-indigo-300 dark:hover:text-white"
            >
              Reset filters
            </button>
          </div>
        )}

        {/* Mobile Stacked Directory Cards (< md breakpoint, zero horizontal scroll, >=40px tap targets) */}
        <div className="space-y-2.5 md:hidden">
          {filteredApps.length === 0 ? (
            <div className="rounded-xl border border-dashed border-slate-300 bg-white px-5 py-8 text-center dark:border-white/15 dark:bg-[#11141D]">
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {searchTerm.trim()
                  ? `No match for "${searchTerm.trim()}" in the ${data.counts.total}-app directory.`
                  : 'No apps match your current filters.'}
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                Launch a live agent run for any unfamiliar SaaS app or URL, or clear filters to browse all guides.
              </p>
              <div className="mt-4 flex flex-col gap-2">
                {searchTerm.trim() && (
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      setQuery(searchTerm.trim());
                      void startInvestigation({
                        query: searchTerm.trim(),
                        refresh: false,
                        useCase: { ...useCase, label: formatUseCaseLabel(useCase) },
                      });
                    }}
                    className="inline-flex min-h-[42px] items-center justify-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white shadow-xs hover:bg-indigo-700 cursor-pointer dark:bg-indigo-500 dark:hover:bg-indigo-400"
                  >
                    <span>Investigate &ldquo;{searchTerm.trim()}&rdquo; live</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                )}
                <button
                  type="button"
                  onClick={resetAllFilters}
                  className="inline-flex min-h-[40px] items-center justify-center rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50 cursor-pointer dark:border-white/10 dark:bg-[#161B27] dark:text-slate-200"
                >
                  Clear filters
                </button>
              </div>
            </div>
          ) : (
            filteredApps.map((app) => {
              const prov = PROVENANCE_STYLES[app.status];
              const diffStyle = getDifficultyStyle(app.difficulty ?? undefined);
              const authMeta = app.authType ? getAuthTypeMeta(app.authType) : null;
              const catAccent = getCategoryAccent(app.category);
              const investigated = app.status !== 'not_yet_investigated';
              return (
                <div
                  key={app.slug}
                  className="rounded-xl border border-slate-200/80 bg-white p-3.5 shadow-2xs dark:border-white/10 dark:bg-[#11141D]"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        aria-hidden="true"
                        className={cn(
                          'flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border font-mono text-xs font-semibold',
                          catAccent.avatar
                        )}
                      >
                        {getAppMonogram(app.name)}
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate text-sm font-semibold text-slate-900 dark:text-slate-100">
                            {app.name}
                          </span>
                          {app.tier === 'demo' && (
                            <span className="rounded border border-indigo-200/80 bg-indigo-50 px-1 py-0.5 font-mono text-[9px] font-semibold uppercase text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300">
                              Demo
                            </span>
                          )}
                        </div>
                        <span
                          className={cn(
                            'mt-1 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium',
                            prov.bg,
                            prov.text,
                            prov.border
                          )}
                        >
                          <span className={cn('h-1.5 w-1.5 rounded-full', prov.dot)} />
                          {provenanceDisplayLabel(app.status)}
                        </span>
                      </div>
                    </div>
                    {app.difficulty && (
                      <span
                        className={cn(
                          'shrink-0 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold',
                          diffStyle.bg,
                          diffStyle.text,
                          diffStyle.border
                        )}
                      >
                        {app.difficulty}
                      </span>
                    )}
                  </div>

                  <div className="mt-3 flex items-center justify-between gap-2 border-t border-slate-100 pt-2.5 dark:border-white/[0.06]">
                    <div className="min-w-0 text-[11px] text-slate-500 dark:text-slate-400">
                      <span className="inline-flex items-center gap-1.5">
                        <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', catAccent.dot)} />
                        <span className="truncate">{app.category}</span>
                      </span>
                      {authMeta && (
                        <span className="ml-2 font-mono text-[10.5px] text-slate-600 dark:text-slate-300">
                          {authMeta.shortLabel}
                        </span>
                      )}
                    </div>
                    {investigated ? (
                      <Link
                        href={`/guide/${encodeURIComponent(app.slug)}`}
                        className="inline-flex min-h-[40px] shrink-0 items-center gap-1 rounded-lg border border-indigo-200/80 bg-indigo-50/70 px-3.5 text-xs font-medium text-indigo-700 transition-colors hover:bg-indigo-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-200"
                      >
                        Open
                        <ArrowUpRight className="h-3.5 w-3.5" />
                      </Link>
                    ) : (
                      <button
                        type="button"
                        onClick={() => triggerRowInvestigation(app)}
                        className="inline-flex min-h-[40px] shrink-0 items-center gap-1 rounded-lg bg-indigo-600 px-3.5 text-xs font-medium text-white cursor-pointer dark:bg-indigo-500"
                      >
                        <Play className="h-3 w-3 fill-current" />
                        Run
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
          <div className="flex items-center justify-between px-1 pt-1 font-mono text-[10.5px] tabular-nums text-slate-500 dark:text-slate-400">
            <span>Showing {filteredApps.length} of {data.counts.total}</span>
            {activeFilterCount > 0 && (
              <button type="button" onClick={resetAllFilters} className="font-sans text-[11px] font-medium text-indigo-600 underline cursor-pointer dark:text-indigo-400">
                Reset filters
              </button>
            )}
          </div>
        </div>

        {/* Dense, Stable Desktop Table (md+ breakpoint, zero layout shift) */}
        <div className="hidden md:block overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-sm dark:border-white/10 dark:bg-[#11141D] dark:ring-1 dark:ring-inset dark:ring-white/5">
          <div className="overflow-x-auto">
            <table className="w-full table-fixed border-collapse text-left text-xs">
              <colgroup>
                <col className="w-[46%] sm:w-[29%]" />
                <col className="hidden sm:table-column sm:w-[20%]" />
                <col className="w-[34%] sm:w-[19%]" />
                <col className="hidden md:table-column md:w-[11%]" />
                <col className="hidden md:table-column md:w-[10%]" />
                <col className="w-[20%] sm:w-[11%]" />
              </colgroup>
              <thead>
                <tr className="border-b border-slate-200/80 bg-slate-50/90 text-[10.5px] font-semibold uppercase tracking-wider text-slate-500 dark:border-white/10 dark:bg-[#161B27] dark:text-slate-400">
                  <th className="px-4 py-2.5">App</th>
                  <th className="hidden px-3 py-2.5 sm:table-cell">Category</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="hidden px-3 py-2.5 md:table-cell">Auth</th>
                  <th className="hidden px-3 py-2.5 md:table-cell">Difficulty</th>
                  <th className="px-4 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-white/[0.06]">
                {filteredApps.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="px-6 py-12 text-center">
                      <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                        {searchTerm.trim()
                          ? `No match for "${searchTerm.trim()}" in the ${data.counts.total}-app directory.`
                          : 'No apps match your current filters.'}
                      </p>
                      <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                        Launch a live agent run for any unfamiliar SaaS app or URL, or clear filters to browse all guides.
                      </p>
                      <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
                        {searchTerm.trim() && (
                          <button
                            type="button"
                            disabled={submitting}
                            onClick={() => {
                              setQuery(searchTerm.trim());
                              void startInvestigation({
                                query: searchTerm.trim(),
                                refresh: false,
                                useCase: { ...useCase, label: formatUseCaseLabel(useCase) },
                              });
                            }}
                            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-medium text-white shadow-xs transition-all hover:bg-indigo-700 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 focus-visible:ring-offset-2 dark:bg-indigo-500 dark:hover:bg-indigo-400 dark:focus-visible:ring-offset-[#11141D]"
                          >
                            <span>Investigate &ldquo;{searchTerm.trim()}&rdquo; live</span>
                            <ArrowRight className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={resetAllFilters}
                          className="rounded-lg border border-slate-200 bg-white px-4 py-2 text-xs font-medium text-slate-700 transition-colors hover:border-indigo-300 hover:bg-indigo-50/50 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 dark:border-white/10 dark:bg-[#161B27] dark:text-slate-200 dark:hover:border-indigo-500/40"
                        >
                          Clear filters
                        </button>
                      </div>
                    </td>
                  </tr>
                ) : (
                  filteredApps.map((app) => {
                    const prov = PROVENANCE_STYLES[app.status];
                    const diffStyle = getDifficultyStyle(app.difficulty ?? undefined);
                    const authMeta = app.authType ? getAuthTypeMeta(app.authType) : null;
                    const catAccent = getCategoryAccent(app.category);
                    const investigated = app.status !== 'not_yet_investigated';
                    const siteSafe = safeUrl(app.website);

                    return (
                      <tr
                        key={app.slug}
                        className="group transition-colors duration-150 hover:bg-indigo-50/40 dark:hover:bg-indigo-500/[0.06]"
                      >
                        <td className="px-4 py-2.5">
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span
                              aria-hidden="true"
                              className={cn(
                                'hidden h-7 w-7 shrink-0 items-center justify-center rounded-md border font-mono text-[11px] font-semibold sm:flex',
                                catAccent.avatar
                              )}
                            >
                              {getAppMonogram(app.name)}
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                {investigated ? (
                                  <Link
                                    href={`/guide/${encodeURIComponent(app.slug)}`}
                                    className="truncate font-medium text-slate-900 transition-colors hover:text-indigo-700 dark:text-slate-100 dark:hover:text-indigo-300"
                                  >
                                    {app.name}
                                  </Link>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => triggerRowInvestigation(app)}
                                    className="truncate text-left font-medium text-slate-900 transition-colors hover:text-indigo-700 cursor-pointer dark:text-slate-100 dark:hover:text-indigo-300"
                                  >
                                    {app.name}
                                  </button>
                                )}
                                {app.tier === 'demo' && (
                                  <span className="shrink-0 rounded border border-indigo-200/80 bg-indigo-50 px-1 py-0.5 font-mono text-[9px] font-semibold uppercase text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300">
                                    Demo
                                  </span>
                                )}
                              </div>
                              <span className="block truncate font-mono text-[10.5px] text-slate-400 dark:text-slate-500">
                                {app.domain
                                  ? app.domain
                                  : siteSafe
                                    ? siteSafe.replace(/^https?:\/\//, '').replace(/\/$/, '')
                                    : app.slug}
                                {app.updatedAt ? ` · ${formatDateShort(app.updatedAt)}` : ''}
                              </span>
                            </div>
                          </div>
                        </td>
                        <td className="hidden px-3 py-2.5 leading-snug text-slate-600 sm:table-cell dark:text-slate-300">
                          <span className="inline-flex items-center gap-1.5">
                            <span
                              aria-hidden="true"
                              className={cn('h-1.5 w-1.5 shrink-0 rounded-full', catAccent.dot)}
                            />
                            <span>{app.category}</span>
                          </span>
                        </td>
                        <td className="px-3 py-2.5">
                          <span
                            className={cn(
                              'inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10px] font-medium',
                              prov.bg,
                              prov.text,
                              prov.border
                            )}
                          >
                            <span className={cn('h-1.5 w-1.5 rounded-full', prov.dot)} />
                            {provenanceDisplayLabel(app.status)}
                          </span>
                        </td>
                        <td className="hidden px-3 py-2.5 md:table-cell">
                          {authMeta ? (
                            <span className="font-mono text-[10.5px] text-slate-700 dark:text-slate-300">
                              {authMeta.shortLabel}
                            </span>
                          ) : (
                            <span className="text-slate-300 dark:text-slate-600">-</span>
                          )}
                        </td>
                        <td className="hidden px-3 py-2.5 md:table-cell">
                          {app.difficulty ? (
                            <span
                              className={cn(
                                'inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold',
                                diffStyle.bg,
                                diffStyle.text,
                                diffStyle.border
                              )}
                            >
                              {app.difficulty}
                            </span>
                          ) : app.status !== 'not_yet_investigated' ? (
                            <span className="inline-flex whitespace-nowrap rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[10px] text-slate-600 dark:border-white/10 dark:bg-white/5 dark:text-slate-300">
                              Not rated
                            </span>
                          ) : (
                            <span className="text-slate-300 dark:text-slate-600">-</span>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          {investigated ? (
                            <Link
                              href={`/guide/${encodeURIComponent(app.slug)}`}
                              className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-200/90 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-800 transition-all duration-150 hover:border-indigo-300 hover:bg-indigo-50/70 hover:text-indigo-700 dark:border-white/10 dark:bg-[#161B27] dark:text-slate-200 dark:hover:border-indigo-500/40 dark:hover:bg-indigo-500/15 dark:hover:text-indigo-300"
                            >
                              Open
                              <ArrowUpRight className="h-3 w-3" />
                            </Link>
                          ) : (
                            <button
                              type="button"
                              onClick={() => triggerRowInvestigation(app)}
                              className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-200/90 bg-slate-50 px-2.5 py-1 text-[11px] font-medium text-slate-700 transition-all duration-150 hover:border-indigo-600 hover:bg-indigo-600 hover:text-white cursor-pointer dark:border-white/10 dark:bg-[#161B27] dark:text-slate-200 dark:hover:border-indigo-500 dark:hover:bg-indigo-500 dark:hover:text-white"
                            >
                              <Play className="h-2.5 w-2.5 fill-current" />
                              Run
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
          <div className="flex items-center justify-between border-t border-slate-100 bg-slate-50/70 px-4 py-2 font-mono text-[10.5px] tabular-nums text-slate-500 dark:border-white/10 dark:bg-[#161B27] dark:text-slate-400">
            <span>
              Showing {filteredApps.length} of {data.counts.total}
            </span>
            {(searchTerm || categoryFilter !== 'all' || difficultyFilter !== 'all' || statusFilter !== 'all') && (
              <button
                type="button"
                onClick={() => {
                  setSearchTerm('');
                  setCategoryFilter('all');
                  setDifficultyFilter('all');
                  setStatusFilter('all');
                }}
                className="font-sans text-[11px] font-medium text-indigo-600 hover:text-indigo-800 underline cursor-pointer dark:text-indigo-400 dark:hover:text-indigo-300"
              >
                Reset filters
              </button>
            )}
          </div>
        </div>
      </section>
    </div>
    </div>
  );
}
