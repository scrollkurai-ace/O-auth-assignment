'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Play,
  Search,
  SlidersHorizontal,
  Sparkles,
} from 'lucide-react';
import type { GuidesListResponse, MergedAppEntry } from '@/lib/api-contracts';
import {
  DEFAULT_USE_CASE,
  formatUseCaseLabel,
  type AmbiguityCandidate,
  type GenerateRequest,
  type Guide,
  type GuideProvenance,
  type UseCaseContext,
} from '@/lib/schema';
import { cn, formatDateShort, safeUrl } from '@/lib/utils';
import { ConceptStrip } from './ConceptStrip';
import { LiveGenerationPanel } from './LiveGenerationPanel';
import { getAuthTypeMeta, getDifficultyStyle, PROVENANCE_STYLES } from './ui-tokens';

interface HomeDirectoryProps {
  initialData: GuidesListResponse;
}

type StatusFilter = 'all' | GuideProvenance;

export function HomeDirectory({ initialData }: HomeDirectoryProps) {
  const [data, setData] = useState<GuidesListResponse>(initialData);
  const [query, setQuery] = useState('');
  const [useCase, setUseCase] = useState<UseCaseContext>(DEFAULT_USE_CASE);
  const [showAdvancedUseCase, setShowAdvancedUseCase] = useState(false);

  const [activeRequest, setActiveRequest] = useState<GenerateRequest | null>(null);
  const [runNonce, setRunNonce] = useState(0);
  const panelAnchorRef = useRef<HTMLDivElement | null>(null);

  // Library filters
  const [searchTerm, setSearchTerm] = useState('');
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');

  const scrollToPanel = useCallback(() => {
    window.setTimeout(() => {
      panelAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 60);
  }, []);

  const startInvestigation = useCallback(
    (req: GenerateRequest) => {
      const normalized: GenerateRequest = {
        ...req,
        useCase: req.useCase ?? {
          ...useCase,
          label: formatUseCaseLabel(useCase),
        },
      };
      setActiveRequest(normalized);
      setRunNonce((n) => n + 1);
      scrollToPanel();
    },
    [useCase, scrollToPanel]
  );

  const handleFormSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = query.trim();
    if (!trimmed) return;
    startInvestigation({
      query: trimmed,
      refresh: false,
      useCase: { ...useCase, label: formatUseCaseLabel(useCase) },
    });
  };

  const handleSelectCandidate = useCallback(
    (candidate: AmbiguityCandidate) => {
      startInvestigation({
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
    // Refresh directory counts from /api/guides and patch immediately
    setData((prev) => {
      const exists = prev.apps.some((a) => a.slug === guide.slug);
      const nextApps: MergedAppEntry[] = exists
        ? prev.apps.map((a) =>
            a.slug === guide.slug
              ? {
                  ...a,
                  status: guide.provenance,
                  authType: guide.verdictCard.authType,
                  difficulty: guide.verdictCard.difficulty,
                  useCaseKey: guide.useCaseKey,
                  updatedAt: guide.generatedAt,
                }
              : a
          )
        : [
            {
              slug: guide.slug,
              name: guide.appName,
              category: 'Custom',
              website: guide.verdictCard.canonicalUrl ?? '',
              tier: 'custom',
              status: guide.provenance,
              authType: guide.verdictCard.authType,
              difficulty: guide.verdictCard.difficulty,
              useCaseKey: guide.useCaseKey,
              updatedAt: guide.generatedAt,
            },
            ...prev.apps,
          ];
      return {
        apps: nextApps,
        counts: {
          total: nextApps.length,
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
      // keep optimistic update
    }
  }, []);

  const demoApps = useMemo(() => data.apps.filter((a) => a.tier === 'demo'), [data.apps]);
  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const a of data.apps) set.add(a.category);
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [data.apps]);

  const filteredApps = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return data.apps.filter((app) => {
      if (statusFilter !== 'all' && app.status !== statusFilter) return false;
      if (categoryFilter !== 'all' && app.category !== categoryFilter) return false;
      if (!q) return true;
      return (
        app.name.toLowerCase().includes(q) ||
        app.slug.toLowerCase().includes(q) ||
        app.category.toLowerCase().includes(q) ||
        (app.shortNote ?? '').toLowerCase().includes(q)
      );
    });
  }, [data.apps, searchTerm, categoryFilter, statusFilter]);

  const updateUseCase = (patch: Partial<UseCaseContext>) => {
    setUseCase((prev) => {
      const next = { ...prev, ...patch };
      next.label = formatUseCaseLabel(next);
      return next;
    });
  };

  const triggerRowInvestigation = (app: MergedAppEntry) => {
    setQuery(app.name);
    startInvestigation({
      query: app.name,
      slug: app.slug,
      refresh: false,
      useCase: { ...useCase, label: formatUseCaseLabel(useCase) },
    });
  };

  return (
    <div className="mx-auto max-w-7xl space-y-8 px-4 py-8 sm:px-6 lg:px-8">
      {/* Above the fold: Value Proposition + Investigate Any App */}
      <section
        id="investigate"
        className="rounded-2xl border border-[#E5E7EB] bg-white p-6 shadow-xs sm:p-8"
      >
        <div className="max-w-3xl">
          <div className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-blue-200 bg-blue-50 px-2.5 py-1 text-[11px] font-medium text-blue-800">
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            <span>Evidence-tagged research · Deterministic rubric · Live read-only probes</span>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A] sm:text-3xl">
            Know what it actually takes to integrate any OAuth app — before writing a line of code.
          </h1>
          <p className="mt-2.5 text-sm leading-relaxed text-[#475569] sm:text-[15px]">
            Enter any SaaS app or developer URL. The agent reads official docs, runs safe read-only
            discovery probes, verifies verbatim excerpts, scores difficulty deterministically, and
            outputs a shareable L1–L4 readiness guide.
          </p>
        </div>

        <form onSubmit={handleFormSubmit} className="mt-6 space-y-3">
          <div className="flex flex-col gap-2.5 sm:flex-row">
            <label htmlFor="investigate-input" className="sr-only">
              App name or URL
            </label>
            <div className="relative flex-1">
              <Search
                className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                id="investigate-input"
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Investigate any app or URL — e.g. Linear, HubSpot, Notion, or https://calendly.com"
                className="w-full rounded-xl border border-[#E5E7EB] bg-[#FAFAFB] py-3 pl-10 pr-4 text-sm text-[#0F172A] placeholder:text-slate-400 transition-colors focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-3 focus:ring-blue-500/15"
              />
            </div>
            <button
              type="submit"
              disabled={!query.trim()}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-[#0F172A] px-5 py-3 text-sm font-semibold text-white shadow-xs transition-colors hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-45 cursor-pointer"
            >
              <Play className="h-3.5 w-3.5 fill-current" aria-hidden="true" />
              <span>Investigate App</span>
            </button>
          </div>

          {/* Inline Use-Case Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-100 bg-slate-50/80 px-3.5 py-2.5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-slate-600">
                <SlidersHorizontal className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                Use case:
              </span>

              {/* Audience toggle */}
              <div
                role="group"
                aria-label="Audience type"
                className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5"
              >
                {(['public', 'internal'] as const).map((aud) => (
                  <button
                    key={aud}
                    type="button"
                    onClick={() => updateUseCase({ audience: aud })}
                    className={cn(
                      'rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                      useCase.audience === aud
                        ? 'bg-[#0F172A] text-white'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    )}
                  >
                    {aud === 'public' ? 'Public (multi-tenant)' : 'Internal (single-org)'}
                  </button>
                ))}
              </div>

              {/* Scope tier toggle */}
              <div
                role="group"
                aria-label="Scope sensitivity"
                className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5"
              >
                {(['narrow', 'restricted'] as const).map((tier) => (
                  <button
                    key={tier}
                    type="button"
                    onClick={() => updateUseCase({ scopeTier: tier })}
                    className={cn(
                      'rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors cursor-pointer',
                      useCase.scopeTier === tier
                        ? 'bg-blue-600 text-white'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    )}
                  >
                    {tier === 'narrow' ? 'Narrow scopes' : 'Restricted scopes'}
                  </button>
                ))}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowAdvancedUseCase((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-[#0F172A] cursor-pointer"
            >
              <span>{showAdvancedUseCase ? 'Hide options' : 'More options'}</span>
              {showAdvancedUseCase ? (
                <ChevronUp className="h-3.5 w-3.5" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" />
              )}
            </button>
          </div>

          {showAdvancedUseCase && (
            <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-3.5 sm:grid-cols-2 text-xs">
              <label className="flex flex-col gap-1">
                <span className="font-medium text-slate-600">Application type</span>
                <select
                  value={useCase.appType}
                  onChange={(e) =>
                    updateUseCase({ appType: e.target.value as UseCaseContext['appType'] })
                  }
                  className="rounded-lg border border-slate-200 bg-[#FAFAFB] px-2.5 py-1.5 text-xs text-[#0F172A]"
                >
                  <option value="ai_agent">AI agent</option>
                  <option value="saas_web">SaaS web app</option>
                  <option value="cli_desktop">CLI / desktop app</option>
                </select>
              </label>
              <label className="flex flex-col gap-1">
                <span className="font-medium text-slate-600">Token storage</span>
                <select
                  value={useCase.tokenStorage}
                  onChange={(e) =>
                    updateUseCase({
                      tokenStorage: e.target.value as UseCaseContext['tokenStorage'],
                    })
                  }
                  className="rounded-lg border border-slate-200 bg-[#FAFAFB] px-2.5 py-1.5 text-xs text-[#0F172A]"
                >
                  <option value="server_side">Server-side encrypted storage</option>
                  <option value="client_side">Client-side storage</option>
                </select>
              </label>
            </div>
          )}

          <p className="text-[11px] text-slate-500">
            Default target: <span className="font-medium text-slate-700">{useCase.label}</span>
          </p>
        </form>
      </section>

      {/* Live Generation Panel (mounted dynamically) */}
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

      {/* 4-Concept Mental Model Strip */}
      <ConceptStrip />

      {/* Curated Demo Guides (5 tier: 'demo' apps) */}
      <section aria-labelledby="demo-guides-heading" className="space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-2">
          <div>
            <h2
              id="demo-guides-heading"
              className="text-lg font-semibold tracking-tight text-[#0F172A]"
            >
              Curated Demo Guides
            </h2>
            <p className="text-xs text-[#475569]">
              Five reference patterns spanning restricted scopes, internal vs marketplace review,
              OAuth App vs GitHub App nuance, partner-gated APIs, and non-OAuth short-circuits.
            </p>
          </div>
          <span className="text-xs font-mono text-slate-500">{demoApps.length} featured</span>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {demoApps.map((app) => {
            const prov = PROVENANCE_STYLES[app.status];
            const diffStyle = getDifficultyStyle(app.difficulty);
            const authMeta = app.authType ? getAuthTypeMeta(app.authType) : null;
            const investigated = app.status !== 'not_yet_investigated';

            const cardContent = (
              <>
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
                    {prov.label}
                  </span>
                  <ArrowUpRight className="h-4 w-4 shrink-0 text-slate-400 transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:text-blue-600" />
                </div>

                <div className="mt-3">
                  <h3 className="text-sm font-semibold text-[#0F172A] group-hover:text-blue-700">
                    {app.name}
                  </h3>
                  <p className="text-[11px] text-slate-500">{app.category}</p>
                </div>

                {app.shortNote && (
                  <p className="mt-2 flex-1 text-xs leading-snug text-[#475569]">{app.shortNote}</p>
                )}

                <div className="mt-3 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2.5">
                  {app.difficulty ? (
                    <span
                      className={cn(
                        'rounded-full border px-2 py-0.5 text-[10.5px] font-semibold',
                        diffStyle.bg,
                        diffStyle.text,
                        diffStyle.border
                      )}
                    >
                      {app.difficulty}
                    </span>
                  ) : (
                    <span className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10.5px] text-slate-500">
                      Unscored
                    </span>
                  )}
                  {authMeta && (
                    <span
                      className={cn(
                        'rounded-full border px-2 py-0.5 text-[10px] font-medium',
                        authMeta.bg,
                        authMeta.text,
                        authMeta.border
                      )}
                    >
                      {authMeta.shortLabel}
                    </span>
                  )}
                </div>
              </>
            );

            if (investigated) {
              return (
                <Link
                  key={app.slug}
                  href={`/guide/${encodeURIComponent(app.slug)}`}
                  className="group flex flex-col rounded-xl border border-[#E5E7EB] bg-white p-4 shadow-2xs transition-all hover:border-blue-300 hover:shadow-sm"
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
                className="group flex flex-col rounded-xl border border-dashed border-slate-300 bg-white p-4 text-left transition-all hover:border-blue-400 hover:shadow-sm cursor-pointer"
              >
                {cardContent}
              </button>
            );
          })}
        </div>
      </section>

      {/* 100-App Library Table */}
      <section id="library" aria-labelledby="library-heading" className="space-y-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 id="library-heading" className="text-lg font-semibold tracking-tight text-[#0F172A]">
              App Readiness Library
            </h2>
            <p className="text-xs text-[#475569]">
              {data.counts.total} apps tracked — click any{' '}
              <span className="font-medium text-slate-700">Not Yet Investigated</span> row to run
              live research right now.
            </p>
          </div>

          {/* Status Filter Pills */}
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Filter by provenance status">
            {(
              [
                { id: 'all', label: 'All', count: data.counts.total },
                { id: 'human_verified', label: 'Human Verified', count: data.counts.humanVerified },
                { id: 'agent_generated', label: 'Agent Generated', count: data.counts.agentGenerated },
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
                    'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium transition-colors cursor-pointer',
                    active
                      ? 'border-[#0F172A] bg-[#0F172A] text-white'
                      : 'border-[#E5E7EB] bg-white text-[#475569] hover:border-slate-300 hover:text-[#0F172A]'
                  )}
                >
                  <span>{pill.label}</span>
                  <span
                    className={cn(
                      'rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none',
                      active ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-600'
                    )}
                  >
                    {pill.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Search & Category Controls */}
        <div className="flex flex-col gap-2.5 sm:flex-row">
          <div className="relative flex-1">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Filter library by app name, category, or slug…"
              aria-label="Filter app library"
              className="w-full rounded-lg border border-[#E5E7EB] bg-white py-2 pl-9 pr-3 text-sm text-[#0F172A] placeholder:text-slate-400 focus:border-blue-500 focus:outline-none focus:ring-2 focus:ring-blue-500/15"
            />
          </div>
          <label htmlFor="category-filter" className="sr-only">
            Filter by category
          </label>
          <select
            id="category-filter"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            className="rounded-lg border border-[#E5E7EB] bg-white px-3 py-2 text-sm text-[#0F172A] focus:border-blue-500 focus:outline-none sm:w-52"
          >
            <option value="all">All categories ({categories.length})</option>
            {categories.map((cat) => (
              <option key={cat} value={cat}>
                {cat}
              </option>
            ))}
          </select>
        </div>

        {/* Responsive Table */}
        <div className="overflow-hidden rounded-xl border border-[#E5E7EB] bg-white shadow-2xs">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[#E5E7EB] bg-slate-50/80 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="px-4 py-3">App</th>
                  <th className="px-4 py-3 hidden sm:table-cell">Category</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3 hidden md:table-cell">Auth</th>
                  <th className="px-4 py-3 hidden md:table-cell">Difficulty</th>
                  <th className="px-4 py-3 hidden lg:table-cell">Updated</th>
                  <th className="px-4 py-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredApps.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-10 text-center text-sm text-slate-500">
                      No apps match the current filters. Try searching above to investigate any app
                      live.
                    </td>
                  </tr>
                ) : (
                  filteredApps.map((app) => {
                    const prov = PROVENANCE_STYLES[app.status];
                    const diffStyle = getDifficultyStyle(app.difficulty);
                    const authMeta = app.authType ? getAuthTypeMeta(app.authType) : null;
                    const investigated = app.status !== 'not_yet_investigated';
                    const siteSafe = safeUrl(app.website);

                    return (
                      <tr
                        key={app.slug}
                        className="group transition-colors hover:bg-slate-50/90"
                      >
                        <td className="px-4 py-3">
                          <div className="flex flex-col">
                            <div className="flex items-center gap-2">
                              {investigated ? (
                                <Link
                                  href={`/guide/${encodeURIComponent(app.slug)}`}
                                  className="font-medium text-[#0F172A] hover:text-blue-700"
                                >
                                  {app.name}
                                </Link>
                              ) : (
                                <button
                                  type="button"
                                  onClick={() => triggerRowInvestigation(app)}
                                  className="text-left font-medium text-[#0F172A] hover:text-blue-700 cursor-pointer"
                                >
                                  {app.name}
                                </button>
                              )}
                              {app.tier === 'demo' && (
                                <span className="rounded bg-blue-50 px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wide text-blue-700 ring-1 ring-inset ring-blue-200">
                                  Demo
                                </span>
                              )}
                              {app.tier === 'custom' && (
                                <span className="rounded bg-violet-50 px-1.5 py-0.5 text-[9.5px] font-semibold uppercase tracking-wide text-violet-700 ring-1 ring-inset ring-violet-200">
                                  Custom
                                </span>
                              )}
                            </div>
                            <span className="text-[11px] text-slate-500">
                              <span className="sm:hidden">{app.category} · </span>
                              {siteSafe ? (
                                <span className="font-mono text-[10.5px]">
                                  {siteSafe.replace(/^https?:\/\//, '').replace(/\/$/, '')}
                                </span>
                              ) : (
                                <span className="font-mono text-[10.5px]">{app.slug}</span>
                              )}
                            </span>
                          </div>
                        </td>
                        <td className="px-4 py-3 hidden text-xs text-[#475569] sm:table-cell">
                          {app.category}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={cn(
                              'inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-medium',
                              prov.bg,
                              prov.text,
                              prov.border
                            )}
                          >
                            <span className={cn('h-1.5 w-1.5 rounded-full', prov.dot)} />
                            {prov.label}
                          </span>
                        </td>
                        <td className="px-4 py-3 hidden md:table-cell">
                          {authMeta ? (
                            <span
                              className={cn(
                                'inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-medium',
                                authMeta.bg,
                                authMeta.text,
                                authMeta.border
                              )}
                            >
                              {authMeta.shortLabel}
                            </span>
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 hidden md:table-cell">
                          {app.difficulty ? (
                            <span
                              className={cn(
                                'inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 text-[10.5px] font-semibold',
                                diffStyle.bg,
                                diffStyle.text,
                                diffStyle.border
                              )}
                            >
                              {app.difficulty}
                            </span>
                          ) : (
                            <span className="text-xs text-slate-400">—</span>
                          )}
                        </td>
                        <td className="px-4 py-3 hidden whitespace-nowrap font-mono text-[11px] text-slate-500 lg:table-cell">
                          {app.updatedAt ? formatDateShort(app.updatedAt) : '—'}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {investigated ? (
                            <Link
                              href={`/guide/${encodeURIComponent(app.slug)}`}
                              className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-[#E5E7EB] bg-white px-2.5 py-1 text-xs font-medium text-[#0F172A] transition-colors hover:border-blue-300 hover:bg-blue-50/40 hover:text-blue-700"
                            >
                              Open Guide
                              <ArrowUpRight className="h-3 w-3" />
                            </Link>
                          ) : (
                            <button
                              type="button"
                              onClick={() => triggerRowInvestigation(app)}
                              className="inline-flex items-center gap-1 whitespace-nowrap rounded-md border border-blue-200 bg-blue-50/70 px-2.5 py-1 text-xs font-medium text-blue-800 transition-colors hover:border-blue-300 hover:bg-blue-100 cursor-pointer"
                            >
                              <Play className="h-2.5 w-2.5 fill-current" />
                              Investigate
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
        </div>
      </section>
    </div>
  );
}
