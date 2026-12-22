'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertOctagon,
  AlertTriangle,
  AppWindow,
  ArrowLeft,
  ArrowRight,
  Bot,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Code2,
  DollarSign,
  ExternalLink,
  FileText,
  KeyRound,
  Layers,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  User,
  Wrench,
} from 'lucide-react';
import {
  CONCEPT_DEFINITIONS,
  READINESS_RUNG_META,
  type ConceptKey,
  type EvidenceItem,
  type Guide,
} from '@/lib/schema';
import { evaluateForUseCase, GATE_LABELS } from '@/lib/rubric';
import { guideToCodingAgentInstructions, guideToMarkdown } from '@/lib/markdown';
import { cn, formatDateShort, safeUrl } from '@/lib/utils';
import { CopyButton } from './CopyButton';
import { EvidenceBadgeList } from './EvidenceBadge';
import { LiveGenerationPanel } from './LiveGenerationPanel';
import { SafeMarkdown } from './SafeMarkdown';
import { VerificationLedgerSection } from './VerificationLedgerSection';
import {
  CONCEPT_ACCENTS,
  DIFFICULTY_STYLES,
  getAuthTypeMeta,
  MANAGED_AUTH_STYLES,
  OWNER_STYLES,
  PREREQ_STATUS_STYLES,
  PROVENANCE_STYLES,
  renderWithPlaceholders,
  RUNG_STATUS_STYLES,
  SEVERITY_STYLES,
} from './ui-tokens';

interface GuideDetailViewProps {
  initialGuide: Guide;
  source: 'db' | 'demo_seed';
}

const CONCEPT_ORDER: ConceptKey[] = [
  'provider_oauth_app',
  'integration',
  'user_connection',
  'managed_oauth_app',
];

const CONCEPT_ICONS: Record<ConceptKey, typeof AppWindow> = {
  provider_oauth_app: AppWindow,
  integration: Code2,
  user_connection: KeyRound,
  managed_oauth_app: Layers,
};

const COMPOSIO_MANAGED_AUTH_URL = 'https://docs.composio.dev/toolkits/managed-auth';

export function GuideDetailView({ initialGuide, source: initialSource }: GuideDetailViewProps) {
  const [guide, setGuide] = useState<Guide>(initialGuide);
  const [source, setSource] = useState<'db' | 'demo_seed'>(initialSource);
  const [refreshOpen, setRefreshOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [rationaleExpanded, setRationaleExpanded] = useState(false);

  // Interactive use-case toggles (never mutates base guide!)
  const [audience, setAudience] = useState<'public' | 'internal'>(guide.useCase.audience);
  const [scopeTier, setScopeTier] = useState<'narrow' | 'restricted'>(guide.useCase.scopeTier);

  const evidenceMap = useMemo(() => {
    const map = new Map<string, EvidenceItem>();
    for (const item of guide.evidence) {
      map.set(item.id, item);
    }
    return map;
  }, [guide.evidence]);

  const evaluation = useMemo(() => {
    return evaluateForUseCase(
      guide.verdictCard.gates,
      guide.verdictCard.authType,
      guide.verdictCard.ladder,
      { audience, scopeTier },
      guide.scopeComparison?.restrictedGatesDelta ?? []
    );
  }, [
    guide.verdictCard.gates,
    guide.verdictCard.authType,
    guide.verdictCard.ladder,
    guide.scopeComparison?.restrictedGatesDelta,
    audience,
    scopeTier,
  ]);

  const isToggledFromBase =
    audience !== guide.useCase.audience || scopeTier !== guide.useCase.scopeTier;

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast((cur) => (cur === msg ? null : cur)), 2400);
  };

  const handleRefreshedGuide = (nextGuide: Guide) => {
    setGuide(nextGuide);
    setSource('db');
    setAudience(nextGuide.useCase.audience);
    setScopeTier(nextGuide.useCase.scopeTier);
    showToast(`Refreshed ${nextGuide.appName} from live research.`);
  };

  const v = guide.verdictCard;
  const prov = PROVENANCE_STYLES[guide.provenance];
  const diffStyle = DIFFICULTY_STYLES[evaluation.rubric.difficulty];
  const authMeta = getAuthTypeMeta(v.authType);
  const managedStyle = MANAGED_AUTH_STYLES[guide.managedAuthCheck.status];
  const isNonOAuthShortCircuit =
    v.shortCircuited ||
    v.authType === 'api_key_only' ||
    v.authType === 'no_public_api' ||
    v.authType === 'partner_only';

  const portalSafe = safeUrl(v.developerPortalUrl);
  const composioDocsSafe = safeUrl(guide.managedAuthCheck.docsUrl) ?? COMPOSIO_MANAGED_AUTH_URL;

  return (
    <div className="mx-auto max-w-7xl px-4 pb-12 sm:px-6 lg:px-8">
      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-lg border border-emerald-200 bg-[#0F172A] px-4 py-2.5 text-xs font-medium text-white shadow-lg"
        >
          <CheckCircle2 className="h-4 w-4 text-emerald-400" aria-hidden="true" />
          <span>{toast}</span>
        </div>
      )}

      {/* Sticky Top Action Bar */}
      <div className="sticky top-14 z-30 -mx-4 mb-6 border-b border-[#E5E7EB] bg-[#FAFAFB]/95 px-4 py-2.5 backdrop-blur-md sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
            <Link
              href="/"
              className="inline-flex items-center gap-1 font-medium text-[#475569] hover:text-[#0F172A]"
            >
              <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
              Directory
            </Link>
            <span className="text-slate-300">/</span>
            <span className="truncate font-semibold text-[#0F172A]">{guide.appName}</span>
            <span
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium',
                prov.bg,
                prov.text,
                prov.border
              )}
            >
              <span className={cn('h-1.5 w-1.5 rounded-full', prov.dot)} />
              {prov.label}
            </span>
            <span className="hidden rounded-full border border-slate-200 bg-white px-2 py-0.5 font-mono text-[10px] text-slate-500 sm:inline">
              {source === 'db' ? 'Saved DB' : 'Demo Seed'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setRefreshOpen((o) => !o)}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#E5E7EB] bg-white px-2.5 py-1.5 text-xs font-medium text-[#0F172A] transition-colors hover:border-blue-300 hover:bg-blue-50/40 cursor-pointer"
            >
              <RefreshCw
                className={cn('h-3.5 w-3.5 text-slate-500', refreshOpen && 'text-blue-600')}
                aria-hidden="true"
              />
              <span>Refresh Live</span>
            </button>
            <CopyButton
              getText={() => guideToMarkdown(guide)}
              label="Copy as Markdown"
              copiedLabel="Markdown copied"
              onCopied={() => showToast('Copied full guide as Markdown.')}
            />
            <CopyButton
              getText={() => guideToCodingAgentInstructions(guide)}
              label="Copy as Coding Agent Instructions"
              copiedLabel="Instructions copied"
              variant="primary"
              onCopied={() => showToast('Copied coding-agent instructions.')}
            />
          </div>
        </div>

        {/* Section Jump Pills */}
        <nav aria-label="Guide sections" className="mt-2 flex gap-1.5 overflow-x-auto pb-0.5">
          {[
            { href: '#verdict', label: 'Verdict' },
            { href: '#ladder', label: 'L1–L4 Ladder' },
            { href: '#concepts', label: '4 Concepts' },
            { href: '#managed-auth', label: 'Managed Auth' },
            { href: '#prerequisites', label: 'Prerequisites' },
            { href: '#steps', label: `Steps (${guide.steps.length})` },
            { href: '#drafts', label: `Drafts (${guide.drafts.length})` },
            { href: '#gotchas', label: `Gotchas (${guide.gotchas.length})` },
            { href: '#ledger', label: 'Ledger & Sources' },
          ].map((sec) => (
            <a
              key={sec.href}
              href={sec.href}
              className="shrink-0 rounded-full border border-transparent bg-white/80 px-2.5 py-1 text-[11px] font-medium text-[#475569] ring-1 ring-inset ring-slate-200/80 transition-colors hover:bg-slate-100 hover:text-[#0F172A]"
            >
              {sec.label}
            </a>
          ))}
        </nav>
      </div>

      {/* Inline Refresh Live SSE Panel */}
      {refreshOpen && (
        <div className="mb-6">
          <LiveGenerationPanel
            request={{
              query: guide.appName,
              slug: guide.slug,
              useCase: { ...guide.useCase, audience, scopeTier },
              refresh: true,
            }}
            onClose={() => setRefreshOpen(false)}
            onGuideReady={(g) => handleRefreshedGuide(g)}
          />
        </div>
      )}

      <div className="space-y-10">
        {/* ================================================================
            1. VERDICT CARD (Above the fold)
        ================================================================ */}
        <section
          id="verdict"
          aria-labelledby="verdict-heading"
          className="rounded-2xl border border-[#E5E7EB] bg-white p-5 shadow-xs sm:p-7"
        >
          <div className="flex flex-col gap-4 border-b border-slate-100 pb-5 lg:flex-row lg:items-start lg:justify-between">
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <h1
                  id="verdict-heading"
                  className="text-2xl font-semibold tracking-tight text-[#0F172A] sm:text-3xl"
                >
                  {guide.appName}
                </h1>
                <span
                  className={cn(
                    'inline-flex items-center rounded-full border px-3 py-0.5 text-sm font-semibold ring-2',
                    diffStyle.bg,
                    diffStyle.text,
                    diffStyle.border,
                    diffStyle.ring
                  )}
                >
                  {evaluation.rubric.difficulty}
                </span>
                <span
                  className={cn(
                    'inline-flex items-center rounded-full border px-2.5 py-0.5 text-xs font-medium',
                    authMeta.bg,
                    authMeta.text,
                    authMeta.border
                  )}
                >
                  {authMeta.label}
                </span>
              </div>

              <p className="max-w-3xl text-sm leading-relaxed text-[#475569]">{v.summary}</p>

              {/* Triggered Gates Chips */}
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span className="text-[11px] font-medium text-slate-500">Triggered gates:</span>
                {evaluation.rubric.triggeredGates.length === 0 ? (
                  <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                    None (zero friction gates active)
                  </span>
                ) : (
                  evaluation.rubric.triggeredGates.map((gate) => (
                    <span
                      key={gate}
                      className="rounded-full border border-slate-200 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-800"
                    >
                      {GATE_LABELS[gate]}
                    </span>
                  ))
                )}
              </div>
            </div>

            <div className="flex shrink-0 flex-col items-start gap-2 text-xs text-slate-500 lg:items-end">
              <div className="inline-flex items-center gap-1.5 rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1 font-mono text-[11px]">
                <Calendar className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                Last checked: <strong className="text-[#0F172A]">{formatDateShort(v.lastChecked)}</strong>
              </div>
              {portalSafe && (
                <a
                  href={portalSafe}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-medium text-blue-700 hover:underline"
                >
                  Open Developer Portal
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              )}
              <EvidenceBadgeList claimIds={v.claimIds} evidenceMap={evidenceMap} compact maxVisible={4} />
            </div>
          </div>

          {/* Non-OAuth / Gated Short-Circuit Callout */}
          {isNonOAuthShortCircuit && (
            <div className="mt-5 flex items-start gap-3 rounded-xl border border-indigo-200 bg-indigo-50/70 p-4 text-xs text-indigo-950">
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-semibold">
                  {v.authType === 'api_key_only'
                    ? 'OAuth short-circuit: API key / token authentication only'
                    : v.authType === 'no_public_api'
                      ? 'Short-circuit: No public API available'
                      : 'Short-circuit: Partner-only API access'}
                </p>
                <p className="leading-relaxed text-indigo-900">
                  {v.shortCircuitReason ??
                    'Standard self-serve OAuth 2.0 app registration and review do not apply to this provider.'}
                </p>
              </div>
            </div>
          )}

          {/* 3 Separate Time Ranges (never collapsed) */}
          <div className="mt-5">
            <h2 className="mb-2.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              <Clock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              Three Distinct Time Estimates (Never Collapsed)
            </h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {[
                {
                  key: 'handsOn',
                  label: '1. Hands-on setup effort',
                  range: v.timeModel.handsOnEffort,
                  accent: 'border-t-blue-500',
                },
                {
                  key: 'reviewWait',
                  label: '2. Provider review / waiting time',
                  range: v.timeModel.providerReviewWait,
                  accent: 'border-t-amber-500',
                },
                {
                  key: 'calendar',
                  label: '3. Likely calendar time (with rework)',
                  range: v.timeModel.likelyCalendarTime,
                  accent: 'border-t-slate-700',
                },
              ].map(({ key, label, range, accent }) => (
                <div
                  key={key}
                  className={cn(
                    'flex flex-col gap-2 rounded-xl border border-[#E5E7EB] border-t-3 bg-[#FAFAFB] p-4',
                    accent
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-[11px] font-medium text-slate-600">{label}</span>
                    {!range.published && (
                      <span className="shrink-0 rounded-full border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-medium text-slate-600">
                        Not published
                      </span>
                    )}
                  </div>
                  <div className="text-lg font-semibold tracking-tight text-[#0F172A]">
                    {range.display}
                  </div>
                  <p className="flex-1 text-xs leading-snug text-[#475569]">{range.basis}</p>
                  {range.claimIds.length > 0 && (
                    <div className="pt-1">
                      <EvidenceBadgeList
                        claimIds={range.claimIds}
                        evidenceMap={evidenceMap}
                        compact
                        maxVisible={3}
                      />
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Costs / Biggest Blocker / Next Action */}
          <div className="mt-5 grid grid-cols-1 gap-3 md:grid-cols-3">
            <div className="rounded-xl border border-[#E5E7EB] bg-white p-4 space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                <DollarSign className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                Costs
              </div>
              <p className="text-xs leading-relaxed text-[#0F172A]">{v.costs.summary}</p>
              {v.costs.tiers.length > 0 && (
                <ul className="space-y-1 text-[11.5px] text-[#475569]">
                  {v.costs.tiers.map((t, i) => (
                    <li key={i} className="flex items-start gap-1.5">
                      <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-slate-400" />
                      <span>{t}</span>
                    </li>
                  ))}
                </ul>
              )}
              <EvidenceBadgeList
                claimIds={v.costs.claimIds}
                evidenceMap={evidenceMap}
                compact
                maxVisible={3}
              />
            </div>

            <div className="rounded-xl border border-rose-200/80 bg-rose-50/40 p-4 space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-rose-800">
                <AlertOctagon className="h-3.5 w-3.5 text-rose-600" aria-hidden="true" />
                Biggest Blocker
              </div>
              <p className="text-xs leading-relaxed text-[#0F172A]">{v.biggestBlocker}</p>
            </div>

            <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/40 p-4 space-y-2">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-800">
                <ArrowRight className="h-3.5 w-3.5 text-emerald-600" aria-hidden="true" />
                Recommended Next Action
              </div>
              <p className="text-xs leading-relaxed text-[#0F172A]">{v.nextAction}</p>
            </div>
          </div>

          {/* Expandable Deterministic Scoring Rationale */}
          <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50/70">
            <button
              type="button"
              onClick={() => setRationaleExpanded((v) => !v)}
              aria-expanded={rationaleExpanded}
              className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left text-xs font-medium text-[#0F172A] cursor-pointer"
            >
              <span className="flex flex-wrap items-center gap-2">
                <ShieldCheck className="h-4 w-4 text-slate-500" aria-hidden="true" />
                <span>Deterministic Scoring Rubric Trace</span>
                <span className="rounded bg-white px-1.5 py-0.5 font-mono text-[10.5px] text-slate-600 ring-1 ring-inset ring-slate-200">
                  Tier: {evaluation.rubric.difficulty} · Score: {evaluation.rubric.score}
                </span>
              </span>
              {rationaleExpanded ? (
                <ChevronUp className="h-4 w-4 text-slate-400" />
              ) : (
                <ChevronDown className="h-4 w-4 text-slate-400" />
              )}
            </button>

            {rationaleExpanded && (
              <div className="space-y-4 border-t border-slate-200 p-4 text-xs">
                <p className="text-[11.5px] text-[#475569]">
                  Difficulty is computed deterministically in code (<code className="font-mono">src/lib/rubric.ts</code>)
                  from verified boolean gates — never guessed by an LLM.
                </p>
                <ul className="list-disc space-y-1 pl-5 text-[#0F172A]">
                  {evaluation.rubric.rationale.map((line, i) => (
                    <li key={i}>{line}</li>
                  ))}
                </ul>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {(Object.keys(evaluation.effectiveGates) as Array<keyof typeof GATE_LABELS>).map(
                    (gateKey) => {
                      const active = evaluation.effectiveGates[gateKey];
                      const evItem = v.gateEvidence[gateKey];
                      return (
                        <div
                          key={gateKey}
                          className="flex flex-col gap-1.5 rounded-lg border border-slate-200 bg-white p-2.5"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-medium text-[#0F172A]">
                              {GATE_LABELS[gateKey]}
                            </span>
                            <span
                              className={cn(
                                'rounded-full px-2 py-0.5 font-mono text-[10px] font-semibold',
                                active
                                  ? 'bg-amber-100 text-amber-900'
                                  : 'bg-slate-100 text-slate-500'
                              )}
                            >
                              {String(active)}
                            </span>
                          </div>
                          {evItem.note && (
                            <p className="text-[11px] leading-snug text-slate-500">{evItem.note}</p>
                          )}
                          <EvidenceBadgeList
                            claimIds={evItem.claimIds}
                            evidenceMap={evidenceMap}
                            compact
                            maxVisible={2}
                          />
                        </div>
                      );
                    }
                  )}
                </div>
              </div>
            )}
          </div>
        </section>

        {/* ================================================================
            2. INTERACTIVE USE-CASE TOGGLE
        ================================================================ */}
        <section
          aria-label="Interactive use-case evaluator"
          className="rounded-xl border border-[#E5E7EB] bg-white p-4 shadow-2xs sm:p-5"
        >
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <SlidersHorizontal className="h-4 w-4 text-blue-600" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-[#0F172A]">
                  Interactive Use-Case Simulator
                </h2>
                {isToggledFromBase && (
                  <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10.5px] font-medium text-indigo-800">
                    Live re-evaluation active
                  </span>
                )}
              </div>
              <p className="text-xs text-[#475569]">
                Toggle audience and scope tier to instantly re-run{' '}
                <code className="font-mono text-[11px]">evaluateForUseCase()</code> against the
                base rubric and L1–L4 ladder.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div
                role="group"
                aria-label="Audience toggle"
                className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5"
              >
                {(['public', 'internal'] as const).map((aud) => (
                  <button
                    key={aud}
                    type="button"
                    onClick={() => setAudience(aud)}
                    className={cn(
                      'rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer',
                      audience === aud
                        ? 'bg-[#0F172A] text-white shadow-2xs'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    )}
                  >
                    {aud === 'public' ? 'Public (multi-tenant)' : 'Internal (single-org)'}
                  </button>
                ))}
              </div>

              <div
                role="group"
                aria-label="Scope tier toggle"
                className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5"
              >
                {(['narrow', 'restricted'] as const).map((tier) => (
                  <button
                    key={tier}
                    type="button"
                    onClick={() => setScopeTier(tier)}
                    className={cn(
                      'rounded-md px-3 py-1.5 text-xs font-medium transition-colors cursor-pointer',
                      scopeTier === tier
                        ? 'bg-blue-600 text-white shadow-2xs'
                        : 'text-[#475569] hover:text-[#0F172A]'
                    )}
                  >
                    {tier === 'narrow' ? 'Narrow scopes' : 'Restricted scopes'}
                  </button>
                ))}
              </div>

              {isToggledFromBase && (
                <button
                  type="button"
                  onClick={() => {
                    setAudience(guide.useCase.audience);
                    setScopeTier(guide.useCase.scopeTier);
                  }}
                  className="text-xs font-medium text-blue-700 hover:underline cursor-pointer"
                >
                  Reset
                </button>
              )}
            </div>
          </div>

          {/* Adjustment Notes explaining WHY difficulty/gates shifted */}
          {evaluation.adjustmentNotes.length > 0 && (
            <div className="mt-3.5 rounded-lg border border-blue-100 bg-blue-50/50 px-3.5 py-2.5">
              <p className="mb-1 text-[10.5px] font-semibold uppercase tracking-wider text-blue-800">
                Why requirements look this way for {audience} + {scopeTier} scopes:
              </p>
              <ul className="space-y-1 text-xs text-slate-700">
                {evaluation.adjustmentNotes.map((note, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-blue-500" />
                    <span>{note}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {guide.scopeComparison && (
            <div className="mt-3 grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-2">
              <div
                className={cn(
                  'rounded-lg border p-3',
                  scopeTier === 'narrow'
                    ? 'border-blue-300 bg-blue-50/30'
                    : 'border-slate-200 bg-slate-50/50'
                )}
              >
                <div className="font-semibold text-[#0F172A]">Narrow scopes note</div>
                <p className="mt-1 text-slate-600">{guide.scopeComparison.narrowNotes}</p>
              </div>
              <div
                className={cn(
                  'rounded-lg border p-3',
                  scopeTier === 'restricted'
                    ? 'border-blue-300 bg-blue-50/30'
                    : 'border-slate-200 bg-slate-50/50'
                )}
              >
                <div className="font-semibold text-[#0F172A]">Restricted scopes note</div>
                <p className="mt-1 text-slate-600">{guide.scopeComparison.restrictedNotes}</p>
              </div>
              <div
                className={cn(
                  'rounded-lg border p-3',
                  audience === 'internal'
                    ? 'border-indigo-300 bg-indigo-50/30'
                    : 'border-slate-200 bg-slate-50/50'
                )}
              >
                <div className="font-semibold text-[#0F172A]">Internal audience note</div>
                <p className="mt-1 text-slate-600">{guide.scopeComparison.internalNotes}</p>
              </div>
              <div
                className={cn(
                  'rounded-lg border p-3',
                  audience === 'public'
                    ? 'border-indigo-300 bg-indigo-50/30'
                    : 'border-slate-200 bg-slate-50/50'
                )}
              >
                <div className="font-semibold text-[#0F172A]">Public multi-tenant note</div>
                <p className="mt-1 text-slate-600">{guide.scopeComparison.publicNotes}</p>
              </div>
            </div>
          )}
        </section>

        {/* ================================================================
            3. L1–L4 READINESS LADDER
        ================================================================ */}
        <section id="ladder" aria-labelledby="ladder-heading" className="space-y-4">
          <div>
            <h2 id="ladder-heading" className="text-lg font-semibold tracking-tight text-[#0F172A]">
              L1–L4 Readiness Ladder
            </h2>
            <p className="text-xs text-[#475569]">
              “Can test on my own account” and “ready for any external user in production” are
              reported separately.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
            {evaluation.ladder.map((rung) => {
              const meta = READINESS_RUNG_META[rung.id];
              const stStyle = RUNG_STATUS_STYLES[rung.status];
              const rDiff = DIFFICULTY_STYLES[rung.difficulty];
              return (
                <div
                  key={rung.id}
                  className="flex flex-col gap-3 rounded-xl border border-[#E5E7EB] bg-white p-4 shadow-2xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="rounded-md bg-[#0F172A] px-2 py-0.5 font-mono text-xs font-semibold text-white">
                      {meta.label}
                    </span>
                    <div className="flex flex-wrap justify-end gap-1">
                      <span
                        className={cn(
                          'rounded-full border px-2 py-0.5 text-[10.5px] font-medium',
                          stStyle.bg,
                          stStyle.text,
                          stStyle.border
                        )}
                      >
                        {stStyle.label}
                      </span>
                      <span
                        className={cn(
                          'rounded-full border px-2 py-0.5 text-[10.5px] font-semibold',
                          rDiff.bg,
                          rDiff.text,
                          rDiff.border
                        )}
                      >
                        {rung.difficulty}
                      </span>
                    </div>
                  </div>

                  <div>
                    <h3 className="text-sm font-semibold text-[#0F172A]">{rung.title}</h3>
                    <p className="mt-1 text-[11px] leading-snug text-slate-500">{rung.definition}</p>
                  </div>

                  <p className="text-xs leading-relaxed text-[#475569]">{rung.summary}</p>

                  {rung.blockers.length > 0 && (
                    <div className="rounded-lg border border-rose-100 bg-rose-50/50 p-2.5 text-[11px]">
                      <div className="mb-1 font-semibold text-rose-800">Blockers</div>
                      <ul className="space-y-0.5 text-rose-900">
                        {rung.blockers.map((b, i) => (
                          <li key={i}>• {b}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {rung.prerequisites.length > 0 && (
                    <div className="text-[11px] text-slate-600">
                      <div className="mb-1 font-semibold text-slate-700">Prerequisites</div>
                      <ul className="space-y-0.5">
                        {rung.prerequisites.map((p, i) => (
                          <li key={i}>• {p}</li>
                        ))}
                      </ul>
                    </div>
                  )}

                  <div className="mt-auto border-t border-slate-100 pt-2.5">
                    <EvidenceBadgeList
                      claimIds={rung.claimIds}
                      evidenceMap={evidenceMap}
                      compact
                      maxVisible={3}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </section>

        {/* ================================================================
            4. THE 4 DISTINCT CONCEPTS (Tailored for this app)
        ================================================================ */}
        <section id="concepts" aria-labelledby="concepts-heading" className="space-y-4">
          <div>
            <h2
              id="concepts-heading"
              className="text-lg font-semibold tracking-tight text-[#0F172A]"
            >
              The 4 Distinct Concepts for {guide.appName}
            </h2>
            <p className="text-xs text-[#475569]">
              Kept strictly separate across setup steps, docs, and exported coding-agent prompts.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2 lg:grid-cols-4">
            {CONCEPT_ORDER.map((key) => {
              const meta = CONCEPT_DEFINITIONS[key];
              const accent = CONCEPT_ACCENTS[key];
              const Icon = CONCEPT_ICONS[key];
              return (
                <div
                  key={key}
                  className={cn(
                    'flex flex-col gap-2 rounded-xl border p-4 shadow-2xs',
                    accent.border,
                    accent.bg
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        'flex h-7 w-7 shrink-0 items-center justify-center rounded-lg',
                        accent.badgeBg
                      )}
                    >
                      <Icon className="h-4 w-4" aria-hidden="true" />
                    </span>
                    <h3 className="text-sm font-semibold text-[#0F172A]">{meta.label}</h3>
                  </div>
                  <p className="text-xs leading-relaxed text-[#0F172A]">
                    {guide.conceptClarification[key]}
                  </p>
                  <p className="mt-auto border-t border-slate-200/70 pt-2 text-[10.5px] leading-snug text-slate-500">
                    {meta.definition}
                  </p>
                </div>
              );
            })}
          </div>
        </section>

        {/* ================================================================
            5. MANAGED AUTH CHECK (Composio)
        ================================================================ */}
        <section id="managed-auth" aria-labelledby="managed-auth-heading" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2
                id="managed-auth-heading"
                className="text-lg font-semibold tracking-tight text-[#0F172A]"
              >
                Managed Auth Check (Composio)
              </h2>
              <p className="text-xs text-[#475569]">
                Can a pre-registered Managed OAuth App replace or defer building your own?
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href={COMPOSIO_MANAGED_AUTH_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-[#E5E7EB] bg-white px-2.5 py-1 text-xs font-medium text-blue-700 hover:bg-blue-50"
              >
                docs.composio.dev/toolkits/managed-auth
                <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          </div>

          <div className="rounded-xl border border-[#E5E7EB] bg-white p-5 shadow-2xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={cn(
                    'rounded-full border px-2.5 py-0.5 text-xs font-semibold',
                    managedStyle.bg,
                    managedStyle.text,
                    managedStyle.border
                  )}
                >
                  {managedStyle.label}
                </span>
                {guide.managedAuthCheck.toolkitSlug && (
                  <code className="rounded bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-700">
                    toolkit: {guide.managedAuthCheck.toolkitSlug}
                  </code>
                )}
                <span className="text-[11px] text-slate-500">
                  Checked {formatDateShort(guide.managedAuthCheck.checkedAt)}
                </span>
              </div>
              {composioDocsSafe !== COMPOSIO_MANAGED_AUTH_URL && (
                <a
                  href={composioDocsSafe}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
                >
                  Provider toolkit docs
                  <ExternalLink className="h-3 w-3" />
                </a>
              )}
            </div>

            <SafeMarkdown
              content={guide.managedAuthCheck.managedAuthNote}
              className="text-sm text-[#475569]"
            />

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3 text-xs">
              <div className="rounded-lg border border-emerald-100 bg-emerald-50/40 p-3.5">
                <h3 className="mb-1.5 font-semibold text-emerald-900">Pros</h3>
                {guide.managedAuthCheck.pros.length === 0 ? (
                  <p className="text-slate-500">None noted.</p>
                ) : (
                  <ul className="space-y-1 text-emerald-950">
                    {guide.managedAuthCheck.pros.map((p, i) => (
                      <li key={i}>• {p}</li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded-lg border border-rose-100 bg-rose-50/40 p-3.5">
                <h3 className="mb-1.5 font-semibold text-rose-900">Cons</h3>
                {guide.managedAuthCheck.cons.length === 0 ? (
                  <p className="text-slate-500">None noted.</p>
                ) : (
                  <ul className="space-y-1 text-rose-950">
                    {guide.managedAuthCheck.cons.map((c, i) => (
                      <li key={i}>• {c}</li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="rounded-lg border border-amber-100 bg-amber-50/40 p-3.5">
                <h3 className="mb-1.5 font-semibold text-amber-900">Trade-offs</h3>
                {guide.managedAuthCheck.tradeoffs.length === 0 ? (
                  <p className="text-slate-500">None noted.</p>
                ) : (
                  <ul className="space-y-1 text-amber-950">
                    {guide.managedAuthCheck.tradeoffs.map((t, i) => (
                      <li key={i}>• {t}</li>
                    ))}
                  </ul>
                )}
              </div>
            </div>

            <div className="border-t border-slate-100 pt-3">
              <EvidenceBadgeList
                claimIds={guide.managedAuthCheck.claimIds}
                evidenceMap={evidenceMap}
              />
            </div>
          </div>
        </section>

        {/* ================================================================
            6. PREREQUISITES
        ================================================================ */}
        <section id="prerequisites" aria-labelledby="prereqs-heading" className="space-y-4">
          <h2 id="prereqs-heading" className="text-lg font-semibold tracking-tight text-[#0F172A]">
            Prerequisites ({guide.prerequisites.length})
          </h2>

          <div className="overflow-hidden rounded-xl border border-[#E5E7EB] bg-white shadow-2xs">
            {guide.prerequisites.length === 0 ? (
              <p className="px-4 py-6 text-xs text-slate-500">No prerequisites listed.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[#E5E7EB] bg-slate-50/80 text-[10.5px] font-semibold uppercase tracking-wider text-slate-500">
                      <th className="px-4 py-3">Prerequisite</th>
                      <th className="px-4 py-3">Rung</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Owner</th>
                      <th className="px-4 py-3">Evidence</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {guide.prerequisites.map((p) => {
                      const pStatus = PREREQ_STATUS_STYLES[p.status];
                      const pOwner = OWNER_STYLES[p.owner];
                      return (
                        <tr key={p.id} className="align-top">
                          <td className="px-4 py-3 max-w-md">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-semibold text-[#0F172A]">{p.title}</span>
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[9.5px] uppercase text-slate-500">
                                {p.category}
                              </span>
                            </div>
                            <p className="mt-1 leading-relaxed text-[#475569]">{p.detail}</p>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-white">
                              {READINESS_RUNG_META[p.requiredForRung].label}
                            </span>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span
                              className={cn(
                                'rounded-full border px-2 py-0.5 text-[10.5px] font-medium',
                                pStatus.bg,
                                pStatus.text,
                                pStatus.border
                              )}
                            >
                              {pStatus.label}
                            </span>
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span
                              className={cn(
                                'rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold',
                                pOwner.bg,
                                pOwner.text,
                                pOwner.border
                              )}
                            >
                              {pOwner.label}
                            </span>
                          </td>
                          <td className="px-4 py-3">
                            <EvidenceBadgeList
                              claimIds={p.claimIds}
                              evidenceMap={evidenceMap}
                              compact
                              maxVisible={3}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>

        {/* ================================================================
            7. NUMBERED SETUP STEPS
        ================================================================ */}
        <section id="steps" aria-labelledby="steps-heading" className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 id="steps-heading" className="text-lg font-semibold tracking-tight text-[#0F172A]">
                Numbered Setup Steps ({guide.steps.length})
              </h2>
              <p className="text-xs text-[#475569]">
                Honest ownership labels: <code className="font-mono">AGENT_DONE</code> always
                includes execution proof, <code className="font-mono">AGENT_CAN_DO</code> can be
                delegated to your coding agent, and <code className="font-mono">YOU</code> requires
                your account/action.
              </p>
            </div>
          </div>

          <ol className="space-y-3.5">
            {guide.steps.map((step) => {
              const ownerStyle = OWNER_STYLES[step.owner];
              const conceptMeta = CONCEPT_DEFINITIONS[step.concept];
              const conceptAccent = CONCEPT_ACCENTS[step.concept];
              const consoleSafe = safeUrl(step.consoleUrl);
              const OwnerIcon =
                step.owner === 'AGENT_DONE'
                  ? CheckCircle2
                  : step.owner === 'AGENT_CAN_DO'
                    ? Bot
                    : User;

              return (
                <li
                  key={step.number}
                  className="rounded-xl border border-[#E5E7EB] bg-white p-4 shadow-2xs sm:p-5 space-y-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2.5">
                    <div className="flex min-w-0 items-start gap-3">
                      <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#0F172A] font-mono text-xs font-semibold text-white">
                        {step.number}
                      </span>
                      <div className="min-w-0">
                        <h3 className="text-sm font-semibold text-[#0F172A]">{step.title}</h3>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <span
                            className={cn(
                              'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold',
                              ownerStyle.bg,
                              ownerStyle.text,
                              ownerStyle.border
                            )}
                          >
                            <OwnerIcon className="h-3 w-3" aria-hidden="true" />
                            {ownerStyle.label}
                          </span>
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] font-medium text-slate-700">
                            {READINESS_RUNG_META[step.targetRung].label}
                          </span>
                          <span
                            className={cn(
                              'rounded px-1.5 py-0.5 text-[10px] font-medium',
                              conceptAccent.badgeBg
                            )}
                          >
                            {conceptMeta.shortLabel}
                          </span>
                        </div>
                      </div>
                    </div>

                    {consoleSafe && (
                      <a
                        href={consoleSafe}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-[#E5E7EB] bg-[#FAFAFB] px-2.5 py-1 text-xs font-medium text-blue-700 hover:border-blue-300 hover:bg-blue-50"
                      >
                        Open Console
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>

                  {/* AGENT_DONE execution proof */}
                  {step.owner === 'AGENT_DONE' && step.ownerProof && (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2 text-xs text-emerald-950">
                      <div className="mb-0.5 flex items-center gap-1.5 font-mono text-[10.5px] font-semibold uppercase tracking-wide text-emerald-800">
                        <Terminal className="h-3 w-3" aria-hidden="true" />
                        Execution Proof
                      </div>
                      <p className="font-mono text-[11px] break-words">{step.ownerProof}</p>
                    </div>
                  )}

                  {/* Exact Inputs key-value table */}
                  {step.exactInputs.length > 0 && (
                    <div className="overflow-hidden rounded-lg border border-slate-200">
                      <table className="w-full border-collapse text-left text-xs">
                        <tbody className="divide-y divide-slate-100">
                          {step.exactInputs.map((inp, idx) => (
                            <tr
                              key={`${inp.key}-${idx}`}
                              className={inp.isPlaceholder ? 'bg-amber-50/40' : 'bg-slate-50/40'}
                            >
                              <td className="w-1/3 px-3 py-2 font-mono text-[11px] font-medium text-slate-700">
                                {inp.key}
                              </td>
                              <td className="px-3 py-2 font-mono text-[11px] text-[#0F172A] break-all">
                                {inp.isPlaceholder ? (
                                  <mark className="rounded bg-amber-100 px-1 py-0.5 font-semibold text-amber-950 ring-1 ring-inset ring-amber-300">
                                    {inp.value}
                                  </mark>
                                ) : (
                                  renderWithPlaceholders(inp.value)
                                )}
                              </td>
                              <td className="w-16 px-2 py-1.5 text-right">
                                <CopyButton
                                  getText={() => inp.value}
                                  label="Copy"
                                  copiedLabel="Ok"
                                  variant="ghost"
                                  size="sm"
                                  className="px-1.5 py-0.5 text-[10.5px]"
                                />
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {step.notes && (
                    <p className="text-xs leading-relaxed text-[#475569]">{step.notes}</p>
                  )}

                  <div className="flex flex-col gap-2 border-t border-slate-100 pt-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <p className="text-xs text-[#0F172A]">
                      <strong className="font-semibold text-slate-600">Done when:</strong>{' '}
                      {step.doneWhen}
                    </p>
                    <EvidenceBadgeList
                      claimIds={step.claimIds}
                      evidenceMap={evidenceMap}
                      compact
                      maxVisible={4}
                    />
                  </div>
                </li>
              );
            })}
          </ol>
        </section>

        {/* ================================================================
            8. COPY-READY DRAFTS
        ================================================================ */}
        <section id="drafts" aria-labelledby="drafts-heading" className="space-y-4">
          <div>
            <h2 id="drafts-heading" className="text-lg font-semibold tracking-tight text-[#0F172A]">
              Copy-Ready Drafts ({guide.drafts.length})
            </h2>
            <p className="text-xs text-[#475569]">
              Every template is stamped <code className="font-mono">DRAFT</code> — replace
              highlighted <mark className="rounded bg-amber-100 px-1 font-mono text-[11px] text-amber-950">[PLACEHOLDERS]</mark> before submitting to any provider portal.
            </p>
          </div>

          {guide.drafts.length === 0 ? (
            <p className="rounded-xl border border-[#E5E7EB] bg-white px-4 py-6 text-xs text-slate-500">
              No draft templates needed for this provider.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {guide.drafts.map((draft) => (
                <article
                  key={draft.id}
                  className="flex flex-col overflow-hidden rounded-xl border border-[#E5E7EB] bg-white shadow-2xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 bg-slate-50/70 px-4 py-2.5">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <FileText className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                      <h3 className="truncate text-xs font-semibold text-[#0F172A]">
                        {draft.title}
                      </h3>
                      <span className="rounded border border-amber-300 bg-amber-100 px-1.5 py-0.5 font-mono text-[9.5px] font-bold tracking-wider text-amber-950">
                        {draft.status}
                      </span>
                    </div>
                    <CopyButton
                      getText={() => draft.content}
                      label="Copy draft"
                      copiedLabel="Copied"
                      onCopied={() => showToast(`Copied draft: ${draft.title}`)}
                    />
                  </div>

                  <div className="flex-1 space-y-2.5 p-4">
                    {draft.placeholders.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                        <span className="text-slate-500">Replace:</span>
                        {draft.placeholders.map((ph) => (
                          <code
                            key={ph}
                            className="rounded bg-amber-50 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-amber-900 ring-1 ring-inset ring-amber-200"
                          >
                            {ph}
                          </code>
                        ))}
                      </div>
                    )}

                    <pre className="overflow-x-auto whitespace-pre-wrap rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-xs leading-relaxed text-[#0F172A]">
                      <code>{renderWithPlaceholders(draft.content)}</code>
                    </pre>

                    {draft.note && (
                      <p className="text-[11.5px] text-[#475569]">{draft.note}</p>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>

        {/* ================================================================
            9. GOTCHAS & BLOCKER PLAYBOOK
        ================================================================ */}
        <section id="gotchas" aria-labelledby="gotchas-heading" className="space-y-4">
          <h2 id="gotchas-heading" className="text-lg font-semibold tracking-tight text-[#0F172A]">
            Gotchas &amp; Blocker Playbook ({guide.gotchas.length})
          </h2>

          {guide.gotchas.length === 0 ? (
            <p className="rounded-xl border border-[#E5E7EB] bg-white px-4 py-6 text-xs text-slate-500">
              No major gotchas recorded.
            </p>
          ) : (
            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
              {guide.gotchas.map((g) => {
                const sev = SEVERITY_STYLES[g.severity];
                return (
                  <article
                    key={g.id}
                    className="flex flex-col gap-3 rounded-xl border border-[#E5E7EB] bg-white p-4 shadow-2xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2">
                        <AlertTriangle
                          className={cn(
                            'mt-0.5 h-4 w-4 shrink-0',
                            g.severity === 'blocker'
                              ? 'text-rose-600'
                              : g.severity === 'high'
                                ? 'text-orange-600'
                                : 'text-amber-600'
                          )}
                          aria-hidden="true"
                        />
                        <h3 className="text-sm font-semibold text-[#0F172A]">{g.symptom}</h3>
                      </div>
                      <span
                        className={cn(
                          'shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide',
                          sev.bg,
                          sev.text,
                          sev.border
                        )}
                      >
                        {sev.label}
                      </span>
                    </div>

                    <div className="space-y-2 text-xs">
                      <div className="flex items-start gap-2 rounded-lg bg-slate-50 p-2.5">
                        <Wrench className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600" />
                        <div>
                          <span className="font-semibold text-[#0F172A]">Workaround: </span>
                          <span className="text-[#475569]">{g.workaround}</span>
                        </div>
                      </div>
                      <div className="flex items-start gap-2 rounded-lg bg-slate-50 p-2.5">
                        <ArrowRight className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate-500" />
                        <div>
                          <span className="font-semibold text-[#0F172A]">Escalation path: </span>
                          <span className="text-[#475569]">{g.escalationPath}</span>
                        </div>
                      </div>
                    </div>

                    <div className="mt-auto pt-1">
                      <EvidenceBadgeList
                        claimIds={g.claimIds}
                        evidenceMap={evidenceMap}
                        compact
                        maxVisible={3}
                      />
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </section>

        {/* ================================================================
            10. VERIFICATION LEDGER & SOURCES
        ================================================================ */}
        <VerificationLedgerSection guide={guide} evidenceMap={evidenceMap} />
      </div>
    </div>
  );
}
