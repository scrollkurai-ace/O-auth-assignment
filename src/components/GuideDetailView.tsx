'use client';

import { useEffect, useMemo, useState } from 'react';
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
  HelpCircle,
  KeyRound,
  Layers,
  Lock,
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
import {
  evaluateForUseCase,
  formatDifficultyLabel,
  GATE_LABELS,
  getEffectiveDisplayAuthType,
  getRatingDisplayLabel,
  isExcerptMatchedNotJudged,
} from '@/lib/rubric';
import { guideToCodingAgentInstructions, guideToMarkdown } from '@/lib/markdown';
import { cn, formatDateShort, safeUrl, sanitizeDisplayMessage } from '@/lib/utils';
import { CopyButton } from './CopyButton';
import { DraftsTabbedViewer } from './DraftsTabbedViewer';
import { EvidenceBadgeList } from './EvidenceBadge';
import { LiveGenerationPanel } from './LiveGenerationPanel';
import { SafeMarkdown } from './SafeMarkdown';
import { VerificationLedgerSection } from './VerificationLedgerSection';
import {
  CONCEPT_ACCENTS,
  DIFFICULTY_STYLES,
  getAppMonogram,
  getAuthTypeMeta,
  getCategoryAccent,
  getDifficultyStyle,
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

/** Pure display cleanup removing raw inline bracketed citation tokens in prose where interactive pills already render nearby. */
function cleanInlineCitationTokens(text: string): string {
  return sanitizeDisplayMessage(text)
    .replace(/\s*\[(?:ev|gm|sl|gh|li|pm|composio)[a-z0-9_.,\s-]*\]/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+\./g, '.')
    .trim();
}

export function GuideDetailView({ initialGuide, source: initialSource }: GuideDetailViewProps) {
  const [guide, setGuide] = useState<Guide>(initialGuide);
  const [source, setSource] = useState<'db' | 'demo_seed'>(initialSource);
  const [refreshOpen, setRefreshOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [rationaleExpanded, setRationaleExpanded] = useState(false);

  // Interactive use-case toggles (never mutates base guide!)
  const [audience, setAudience] = useState<'public' | 'internal'>(guide.useCase.audience);
  const [scopeTier, setScopeTier] = useState<'narrow' | 'restricted'>(guide.useCase.scopeTier);
  const [activeSection, setActiveSection] = useState<string>('verdict');
  const [scrolledPastVerdict, setScrolledPastVerdict] = useState(false);

  // Interactive step checklist (persisted per guide slug in localStorage)
  const checklistKey = `oauth-checklist:${guide.slug}`;
  const [checkedSteps, setCheckedSteps] = useState<number[]>([]);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(checklistKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setCheckedSteps(parsed.filter((n): n is number => typeof n === 'number'));
          return;
        }
      }
      setCheckedSteps([]);
    } catch {
      setCheckedSteps([]);
    }
  }, [checklistKey]);

  const toggleStep = (stepNumber: number) => {
    setCheckedSteps((prev) => {
      const next = prev.includes(stepNumber)
        ? prev.filter((n) => n !== stepNumber)
        : [...prev, stepNumber].sort((a, b) => a - b);
      try {
        localStorage.setItem(checklistKey, JSON.stringify(next));
      } catch {
        // ignore quota errors
      }
      return next;
    });
  };

  const resetChecklist = () => {
    setCheckedSteps([]);
    try {
      localStorage.removeItem(checklistKey);
    } catch {
      // ignore storage errors
    }
    showToast('Step checklist reset.');
  };

  useEffect(() => {
    const onScroll = () => {
      const el = document.getElementById('verdict');
      if (!el) return;
      const rect = el.getBoundingClientRect();
      setScrolledPastVerdict(rect.bottom < 110);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    const ids = [
      'verdict',
      'ladder',
      'concepts',
      'managed-auth',
      'prerequisites',
      'steps',
      'drafts',
      'gotchas',
      'ledger',
    ];
    if (typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]?.target.id) {
          setActiveSection(visible[0].target.id);
        }
      },
      { rootMargin: '-20% 0px -65% 0px', threshold: [0, 0.25] }
    );
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, []);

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
      guide.scopeComparison?.restrictedGatesDelta ?? [],
      guide.verdictCard.rated !== false && guide.verdictCard.difficulty !== null
    );
  }, [
    guide.verdictCard.gates,
    guide.verdictCard.authType,
    guide.verdictCard.ladder,
    guide.verdictCard.rated,
    guide.verdictCard.difficulty,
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
  const diffStyle = getDifficultyStyle(evaluation.rubric.difficulty ?? undefined);
  const effectiveAuthType = getEffectiveDisplayAuthType(guide);
  const authMeta = getAuthTypeMeta(effectiveAuthType);
  const managedStyle = MANAGED_AUTH_STYLES[guide.managedAuthCheck.status];
  const isNonOAuthShortCircuit =
    v.shortCircuited ||
    v.authType === 'api_key_only' ||
    v.authType === 'no_public_api' ||
    v.authType === 'partner_only';

  const portalSafe = safeUrl(v.developerPortalUrl);
  const composioDocsSafe = safeUrl(guide.managedAuthCheck.docsUrl) ?? COMPOSIO_MANAGED_AUTH_URL;
  const appAccent = getCategoryAccent(guide.slug);
  const isWaitInstant =
    v.timeModel.providerReviewWait.display !== null &&
    /\b(none|0\s*(?:min|sec|day|hr|hour|week|business)|instant|no review|not required)\b/i.test(
      v.timeModel.providerReviewWait.display
    );
  const allRungsBlocked =
    evaluation.ladder.length > 0 && evaluation.ladder.every((r) => r.status === 'blocked');
  const isPartialGuide = Boolean(guide.verificationLedger.stats.partial);
  const isUnratedGuide =
    v.rated === false ||
    v.difficulty === null ||
    v.runState === 'failed' ||
    (guide.verificationLedger.stats.pagesRead === 0 && !v.shortCircuited);
  const isDifficultyUnverified = allRungsBlocked || isPartialGuide || isUnratedGuide;
  const difficultyLabel = formatDifficultyLabel(
    evaluation.rubric.difficulty,
    evaluation.rubric.isLowerBound
  );
  const unknownGatesList = evaluation.rubric.unknownGates ?? [];

  const isBareConsumerUrl = (url: string | null): boolean => {
    if (!url) return false;
    try {
      const parsed = new URL(url);
      const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
      const pathClean = parsed.pathname.replace(/\/+$/, '');
      const devPrefix = /^(dev|developer|developers|docs|doc|api|console|platform|apps|portal|cloud|build|partners)\./.test(host);
      return !devPrefix && pathClean.length === 0;
    } catch {
      return true;
    }
  };
  const safeConsolePortal = portalSafe && !isBareConsumerUrl(portalSafe) ? portalSafe : null;

  if (isUnratedGuide) {
    const reasons = Array.from(
      new Set([
        ...(v.missingEvidence ?? []),
        ...guide.verificationLedger.stats.partialReasons.map((r) => sanitizeDisplayMessage(r)),
      ])
    ).filter(Boolean);

    const verifiedFacts = guide.evidence.filter(
      (e) =>
        e.tag === 'OFFICIAL' &&
        e.verification?.excerptMatched === true &&
        e.verification?.judgeSupported !== false
    );
    const officialLinks = guide.sources.filter((s) => s.type === 'official' && safeUrl(s.url));

    return (
      <div className="mx-auto max-w-5xl space-y-6 px-4 py-6 pb-14 sm:px-6 lg:px-8">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-md text-xs font-medium text-slate-600 hover:text-indigo-700 dark:text-slate-300 dark:hover:text-indigo-300"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
            Back to Directory
          </Link>
          <button
            type="button"
            onClick={() => setRefreshOpen((o) => !o)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-medium text-white shadow-xs transition-colors hover:bg-indigo-700 cursor-pointer dark:bg-indigo-500 dark:hover:bg-indigo-400"
          >
            <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
            Retry Live
          </button>
        </div>

        {refreshOpen && (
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
        )}

        <section
          aria-labelledby="unrated-heading"
          className="overflow-hidden rounded-2xl border border-amber-300/80 bg-white shadow-sm dark:border-amber-500/30 dark:bg-[#11141D]"
        >
          <div className="border-b border-amber-200/80 bg-amber-50/70 p-5 sm:p-6 dark:border-amber-500/25 dark:bg-amber-500/10">
            <div className="flex flex-wrap items-center gap-2.5">
              <h1
                id="unrated-heading"
                className="text-2xl font-semibold tracking-tight text-slate-900 dark:text-slate-50"
              >
                {guide.appName}
              </h1>
              <span className="rounded-full border border-slate-300 bg-slate-100 px-2.5 py-0.5 font-mono text-xs font-semibold text-slate-700 dark:border-white/15 dark:bg-white/10 dark:text-slate-200">
                {getRatingDisplayLabel(guide)}
              </span>
              <span className="rounded-full border border-amber-300 bg-white px-2.5 py-0.5 font-mono text-[11px] font-medium text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300">
                Run state: {v.runState === 'failed' ? 'Failed' : 'Partial'}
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
            </div>
            <p className="mt-2.5 max-w-3xl text-sm text-slate-700 dark:text-slate-300">
              No verdict was issued because official documentation evidence was insufficient or unreachable. Per our scoring rules, failed or ungrounded runs never receive a difficulty tier, L1-L4 rating, or generic setup drafts.
            </p>
          </div>

          <div className="space-y-5 p-5 sm:p-6 text-xs">
            <div className="rounded-xl border border-rose-200/80 bg-rose-50/70 p-4 dark:border-rose-500/30 dark:bg-rose-500/10">
              <h2 className="font-semibold text-rose-900 dark:text-rose-200">
                What failed or is missing
              </h2>
              {reasons.length > 0 ? (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-rose-900 dark:text-rose-200/90">
                  {reasons.map((r, i) => (
                    <li key={i}>{r}</li>
                  ))}
                </ul>
              ) : (
                <p className="mt-1.5 text-rose-900 dark:text-rose-200/90">
                  Readable official documentation covering app registration and production access was not retrieved during this run.
                </p>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 dark:border-white/10 dark:bg-[#161B27]">
                <h2 className="font-semibold text-slate-900 dark:text-slate-100">
                  What is known
                </h2>
                <ul className="mt-2 space-y-1.5 text-slate-700 dark:text-slate-300">
                  <li>
                    Pages read: <span className="font-mono font-semibold">{guide.verificationLedger.stats.pagesRead}</span> (blocked: <span className="font-mono">{guide.verificationLedger.stats.pagesBlocked}</span>)
                  </li>
                  <li>
                    Claims extracted: <span className="font-mono font-semibold">{guide.verificationLedger.stats.claimsExtracted}</span>
                  </li>
                  <li>
                    Composio managed auth:{' '}
                    <span className="font-mono font-semibold">{managedStyle.label}</span>
                  </li>
                  {safeConsolePortal ? (
                    <li>
                      Developer portal:{' '}
                      <a
                        href={safeConsolePortal}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                      >
                        {safeConsolePortal}
                      </a>
                    </li>
                  ) : (
                    <li>Developer portal URL: Not yet verified</li>
                  )}
                </ul>
              </div>

              <div className="rounded-xl border border-indigo-200/80 bg-indigo-50/70 p-4 dark:border-indigo-500/30 dark:bg-indigo-500/10">
                <h2 className="font-semibold text-indigo-950 dark:text-indigo-200">
                  Next step
                </h2>
                <p className="mt-2 leading-relaxed text-indigo-900 dark:text-indigo-200/90">
                  {cleanInlineCitationTokens(v.nextAction)}
                </p>
                <p className="mt-2 text-[11px] text-indigo-800/80 dark:text-indigo-300/80">
                  Last checked: {formatDateShort(v.lastChecked)}
                </p>
              </div>
            </div>

            {/* Verified facts collected so far (even when overall guide is Not rated) */}
            <div className="rounded-xl border border-emerald-200/80 bg-emerald-50/50 p-4 dark:border-emerald-500/30 dark:bg-emerald-500/10">
              <h2 className="font-semibold text-emerald-950 dark:text-emerald-200">
                Verified facts from official docs ({verifiedFacts.length})
              </h2>
              {verifiedFacts.length > 0 ? (
                <ul className="mt-2.5 space-y-2.5">
                  {verifiedFacts.slice(0, 8).map((fact) => {
                    const href = safeUrl(fact.sourceUrl);
                    return (
                      <li
                        key={fact.id}
                        className="rounded-lg border border-emerald-200/70 bg-white/90 p-3 dark:border-white/10 dark:bg-[#11141D]"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <p className="font-medium text-slate-900 dark:text-slate-100">
                            {fact.claim}
                          </p>
                          {isExcerptMatchedNotJudged(fact) && (
                            <span className="rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-medium text-slate-700 dark:border-white/15 dark:bg-white/10 dark:text-slate-300">
                              excerpt matched, not judged
                            </span>
                          )}
                        </div>
                        {fact.excerpt && (
                          <blockquote className="mt-1.5 border-l-2 border-emerald-400 pl-2.5 font-mono text-[11px] text-slate-600 dark:text-slate-300">
                            {fact.excerpt}
                          </blockquote>
                        )}
                        {href && (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                          >
                            {href}
                            <ExternalLink className="h-3 w-3" aria-hidden="true" />
                          </a>
                        )}
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <p className="mt-1.5 text-slate-600 dark:text-slate-300">
                  No verified official excerpts were recorded during this run.
                </p>
              )}
            </div>

            {/* Official links discovered */}
            {officialLinks.length > 0 && (
              <div className="rounded-xl border border-slate-200/80 bg-white p-4 dark:border-white/10 dark:bg-[#161B27]">
                <h2 className="font-semibold text-slate-900 dark:text-slate-100">
                  Official links fetched ({officialLinks.length})
                </h2>
                <ul className="mt-2 space-y-1.5">
                  {officialLinks.slice(0, 8).map((src) => {
                    const href = safeUrl(src.url);
                    if (!href) return null;
                    return (
                      <li key={src.url} className="flex flex-wrap items-center justify-between gap-2">
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-w-0 items-center gap-1 truncate font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                        >
                          <span className="truncate">{src.title || href}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
                        </a>
                        <span className="font-mono text-[10.5px] text-slate-500 dark:text-slate-400">
                          {src.excerptCount} excerpt(s)
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        </section>

        <section id="ledger" className="space-y-4">
          <VerificationLedgerSection guide={guide} evidenceMap={evidenceMap} />
        </section>
      </div>
    );
  }

  const completedStepCount = guide.steps.filter((s) => checkedSteps.includes(s.number)).length;
  const totalStepCount = guide.steps.length;
  const checklistPct =
    totalStepCount > 0 ? Math.round((completedStepCount / totalStepCount) * 100) : 0;

  return (
    <div className="mx-auto max-w-7xl px-4 pb-12 sm:px-6 lg:px-8">
      {/* Toast Notification */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          data-print-hidden="true"
          className="fixed bottom-5 right-5 z-50 flex max-w-sm items-center gap-2 rounded-lg border border-emerald-500/40 bg-slate-900 px-4 py-2.5 text-xs font-medium text-slate-50 shadow-lg dark:bg-[#161B27] dark:text-slate-100 print:hidden"
        >
          <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400" aria-hidden="true" />
          <span>{toast}</span>
        </div>
      )}

      {/* Scroll-Aware Sticky Top Action Bar */}
      <div
        data-print-hidden="true"
        className={cn(
          'sticky top-[57px] z-30 -mx-4 mb-6 border-b px-4 backdrop-blur-md sm:-mx-6 sm:px-6 lg:-mx-8 lg:px-8 print:hidden',
          scrolledPastVerdict
            ? 'guide-sticky-bar-scrolled py-1.5 sm:py-2 shadow-sm'
            : 'guide-sticky-bar py-2.5'
        )}
      >
        <div
          className={cn(
            'flex-wrap items-center justify-between gap-2.5',
            scrolledPastVerdict ? 'hidden sm:flex' : 'flex'
          )}
        >
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
            {scrolledPastVerdict ? (
              <>
                <span
                  aria-hidden="true"
                  className={cn(
                    'flex h-6 w-6 shrink-0 items-center justify-center rounded-md border font-mono text-[10.5px] font-bold',
                    appAccent.avatar
                  )}
                >
                  {getAppMonogram(guide.appName)}
                </span>
                <span className="truncate font-semibold text-slate-900 dark:text-slate-100">
                  {guide.appName}
                </span>
                <span
                  className={cn(
                    'rounded-full border px-2 py-0.5 font-mono text-[10px] font-semibold',
                    isDifficultyUnverified
                      ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300'
                      : `${diffStyle.bg} ${diffStyle.text} ${diffStyle.border}`
                  )}
                >
                  {isDifficultyUnverified ? 'Unverified' : difficultyLabel}
                </span>
                {totalStepCount > 0 && (
                  <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-[10px] font-medium tabular-nums text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300">
                    {completedStepCount}/{totalStepCount} steps
                  </span>
                )}
              </>
            ) : (
              <>
                <Link
                  href="/"
                  className="inline-flex items-center gap-1 font-medium text-slate-600 hover:text-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 rounded dark:text-slate-300 dark:hover:text-indigo-300"
                >
                  <ArrowLeft className="h-3.5 w-3.5" aria-hidden="true" />
                  Directory
                </Link>
                <span className="text-slate-300 dark:text-slate-600">/</span>
                <span className="truncate font-semibold text-slate-900 dark:text-slate-100">{guide.appName}</span>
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
                <span className="hidden rounded-full border border-slate-200 bg-white px-2 py-0.5 font-mono text-[10px] text-slate-500 sm:inline dark:border-white/10 dark:bg-[#161B27] dark:text-slate-400">
                  {source === 'db' ? 'Saved DB' : 'Demo Seed'}
                </span>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {!scrolledPastVerdict && (
              <button
                type="button"
                onClick={() => setRefreshOpen((o) => !o)}
                className="inline-flex items-center gap-1.5 rounded-md border border-slate-200/80 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-800 shadow-2xs transition-all duration-150 hover:border-indigo-300 hover:bg-indigo-50/60 hover:text-indigo-700 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 dark:border-white/10 dark:bg-[#161B27] dark:text-slate-100 dark:hover:border-indigo-500/40 dark:hover:bg-indigo-500/15 dark:hover:text-indigo-300"
              >
                <RefreshCw
                  className={cn('h-3.5 w-3.5 text-slate-500 dark:text-slate-400', refreshOpen && 'text-indigo-600 dark:text-indigo-400')}
                  aria-hidden="true"
                />
                <span>Refresh Live</span>
              </button>
            )}
            <CopyButton
              getText={() => (typeof window !== 'undefined' ? window.location.href : `/guide/${guide.slug}`)}
              label={scrolledPastVerdict ? 'Share' : 'Share URL'}
              copiedLabel="Copied!"
              onCopied={() => showToast('Share link copied to clipboard')}
            />
            <CopyButton
              getText={() => guideToMarkdown(guide)}
              label="Copy Markdown"
              copiedLabel="Copied!"
              onCopied={() =>
                showToast(
                  `Copied Markdown guide with ${guide.steps.length} steps and ${guide.sources.length} sources`
                )
              }
            />
            <CopyButton
              getText={() => guideToCodingAgentInstructions(guide)}
              label="Copy for Coding Agent"
              copiedLabel="Copied!"
              variant="primary"
              onCopied={() =>
                showToast(
                  `Copied coding-agent instructions (${guide.steps.length} steps, ${guide.drafts.length} drafts)`
                )
              }
            />
          </div>
        </div>

        {/* Section Jump Pills (mobile / tablet only: subtle fade edges, scrollbar hidden, thumb-friendly height) */}
        <nav
          aria-label="Guide sections"
          className="scroll-fade-x scrollbar-none mt-1.5 sm:mt-2 flex gap-1.5 overflow-x-auto pb-0.5 pr-4 xl:hidden"
        >
          {[
            { id: 'verdict', href: '#verdict', label: 'Verdict' },
            { id: 'ladder', href: '#ladder', label: 'Ladder' },
            { id: 'managed-auth', href: '#managed-auth', label: 'Managed Auth' },
            { id: 'steps', href: '#steps', label: `Steps (${guide.steps.length})` },
            { id: 'drafts', href: '#drafts', label: `Drafts (${guide.drafts.length})` },
            { id: 'gotchas', href: '#gotchas', label: `Gotchas (${guide.gotchas.length})` },
            { id: 'ledger', href: '#ledger', label: 'Verification' },
          ].map((sec) => {
            const isActive = activeSection === sec.id;
            return (
              <a
                key={sec.href}
                href={sec.href}
                onClick={() => setActiveSection(sec.id)}
                className={cn(
                  'inline-flex min-h-[34px] shrink-0 items-center rounded-full border px-3 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60',
                  isActive
                    ? 'border-indigo-500/40 bg-indigo-50 text-indigo-700 dark:border-indigo-500/40 dark:bg-indigo-500/20 dark:text-indigo-200'
                    : 'border-slate-200/80 bg-white/90 text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:border-white/10 dark:bg-[#161B27] dark:text-slate-300'
                )}
              >
                {sec.label}
              </a>
            );
          })}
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

      <div className="xl:grid xl:grid-cols-[minmax(0,1fr)_188px] xl:gap-8">
      <div className="min-w-0 space-y-10">
        {/* ================================================================
            1. VERDICT CARD (Above the fold)
        ================================================================ */}
        <section
          id="verdict"
          aria-labelledby="verdict-heading"
          className="overflow-hidden rounded-2xl border border-slate-200/80 bg-white shadow-sm dark:border-white/10 dark:bg-[#11141D] dark:ring-1 dark:ring-inset dark:ring-white/5"
        >
          <span aria-hidden="true" className={cn('block h-1 w-full', diffStyle.topBar)} />
          <div className={cn('border-b border-slate-200/70 p-5 sm:p-7 dark:border-white/10', diffStyle.headerTint)}>
          <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:justify-between">
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center gap-2.5">
                <span
                  aria-hidden="true"
                  className={cn(
                    'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border font-mono text-base font-bold shadow-2xs',
                    appAccent.avatar
                  )}
                >
                  {getAppMonogram(guide.appName)}
                </span>
                <h1
                  id="verdict-heading"
                  className="text-2xl font-semibold tracking-tight text-slate-900 sm:text-3xl dark:text-slate-50"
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
                  {difficultyLabel}
                </span>
                {isDifficultyUnverified && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300">
                    <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                    {isPartialGuide ? 'Unverified (partial run)' : 'Incomplete (all rungs blocked)'}
                  </span>
                )}
                {!isDifficultyUnverified && evaluation.rubric.isLowerBound && (
                  <span className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300">
                    <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                    Lower bound ({unknownGatesList.length} unknown gate{unknownGatesList.length === 1 ? '' : 's'})
                  </span>
                )}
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

              <p className="max-w-3xl text-sm leading-relaxed text-slate-700 dark:text-slate-300">
                {cleanInlineCitationTokens(v.summary)}
              </p>

              {/* Triggered Gates Chips */}
              <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Triggered gates:</span>
                {evaluation.rubric.triggeredGates.length === 0 ? (
                  isDifficultyUnverified ? (
                    <span className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300">
                      Not confirmed (docs blocked or partial run)
                    </span>
                  ) : (
                    <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300">
                      None (zero friction gates active)
                    </span>
                  )
                ) : (
                  evaluation.rubric.triggeredGates.map((gate) => (
                    <span
                      key={gate}
                      className="rounded-full border border-slate-200/90 bg-white/80 px-2 py-0.5 text-[11px] font-medium text-slate-700 dark:border-white/15 dark:bg-white/5 dark:text-slate-200"
                    >
                      {GATE_LABELS[gate]}
                    </span>
                  ))
                )}
              </div>
              {evaluation.rubric.isLowerBound && unknownGatesList.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                  <span className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                    Unknown gates (could raise tier):
                  </span>
                  {unknownGatesList.map((gate) => (
                    <span
                      key={gate}
                      className="rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-200"
                    >
                      {GATE_LABELS[gate]}
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="flex shrink-0 flex-col items-start gap-2 text-xs text-slate-500 lg:items-end dark:text-slate-400">
              <div className="inline-flex items-center gap-1.5 rounded-md border border-slate-200/90 bg-white/85 px-2.5 py-1 font-mono text-[11px] dark:border-white/10 dark:bg-[#161B27]">
                <Calendar className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                Last checked: <strong className="text-slate-900 dark:text-slate-100">{formatDateShort(v.lastChecked)}</strong>
              </div>
              {portalSafe && (
                <a
                  href={portalSafe}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 font-medium text-indigo-600 hover:underline dark:text-indigo-400"
                >
                  Open Developer Portal
                  <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              )}
              <EvidenceBadgeList claimIds={v.claimIds} evidenceMap={evidenceMap} compact maxVisible={4} />
            </div>
          </div>
          </div>

          <div className="p-5 sm:p-7">

          {/* Prominent Top Banner for Partial or Blocked-Doc Guides */}
          {(isPartialGuide || allRungsBlocked) && (
            <div className="mb-5 flex items-start gap-3 rounded-xl border border-amber-300/80 border-l-4 border-l-amber-500 bg-amber-50/80 p-4 text-xs text-amber-950 dark:border-amber-500/30 dark:border-l-amber-400 dark:bg-amber-500/10 dark:text-amber-200">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-semibold">
                  {isPartialGuide
                    ? 'Partial verification run: treat difficulty tier as provisional'
                    : 'Incomplete documentation: all readiness rungs are currently blocked or unverified'}
                </p>
                <p className="leading-relaxed text-amber-900 dark:text-amber-200/90">
                  {isPartialGuide && guide.verificationLedger.stats.partialReasons.length > 0
                    ? sanitizeDisplayMessage(guide.verificationLedger.stats.partialReasons[0])
                    : 'One or more official documentation pages were blocked or rate-limited. Do not rely on the raw rubric score of 0 until you verify inside the signed-in provider portal or re-run live.'}
                </p>
              </div>
            </div>
          )}

          {/* Non-OAuth / Gated Short-Circuit Callout */}
          {isNonOAuthShortCircuit && (
            <div className="mb-5 flex items-start gap-3 rounded-xl border border-indigo-200 bg-indigo-50/70 p-4 text-xs text-indigo-950 dark:border-indigo-500/30 dark:bg-indigo-500/10 dark:text-indigo-200">
              <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
              <div className="space-y-1">
                <p className="font-semibold">
                  {v.authType === 'api_key_only'
                    ? 'OAuth short-circuit: API key / token authentication only'
                    : v.authType === 'no_public_api'
                      ? 'Short-circuit: No public API available'
                      : 'Short-circuit: Partner-only API access'}
                </p>
                <p className="leading-relaxed text-indigo-900 dark:text-indigo-200/90">
                  {v.shortCircuitReason ??
                    'Standard self-serve OAuth 2.0 app registration and review do not apply to this provider.'}
                </p>
              </div>
            </div>
          )}

          {/* 3 Separate Time Ranges (never collapsed) */}
          <div>
            <h2 className="mb-2.5 flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              <Clock className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
              Three Distinct Time Estimates (Never Collapsed)
            </h2>
            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              {[
                {
                  key: 'handsOn',
                  label: '1. Hands-on setup effort',
                  range: v.timeModel.handsOnEffort,
                  tileClass:
                    'border-indigo-200/70 border-t-indigo-500 bg-indigo-50/55 dark:border-indigo-500/25 dark:border-t-indigo-400 dark:bg-indigo-500/10',
                },
                {
                  key: 'reviewWait',
                  label: '2. Provider review / waiting time',
                  range: v.timeModel.providerReviewWait,
                  tileClass: isWaitInstant
                    ? 'border-emerald-200/70 border-t-emerald-500 bg-emerald-50/55 dark:border-emerald-500/25 dark:border-t-emerald-400 dark:bg-emerald-500/10'
                    : 'border-amber-200/70 border-t-amber-500 bg-amber-50/55 dark:border-amber-500/25 dark:border-t-amber-400 dark:bg-amber-500/10',
                },
                {
                  key: 'calendar',
                  label: '3. Likely calendar time (with rework)',
                  range: v.timeModel.likelyCalendarTime,
                  tileClass:
                    'border-violet-200/70 border-t-violet-500 bg-violet-50/50 dark:border-violet-500/25 dark:border-t-violet-400 dark:bg-violet-500/10',
                },
              ].map(({ key, label, range, tileClass }) => (
                <div
                  key={key}
                  className={cn(
                    'flex flex-col gap-2 rounded-xl border border-t-3 p-4',
                    tileClass
                  )}
                >
                  <div className="flex items-start justify-between gap-2">
                    <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300">{label}</span>
                    {!range.published && (
                      <span className="shrink-0 rounded-full border border-slate-300/80 bg-white/90 px-2 py-0.5 text-[10px] font-medium text-slate-600 dark:border-white/15 dark:bg-white/5 dark:text-slate-300">
                        {!range.display || /not published|unknown/i.test(range.display) ? 'Not published' : 'Unverified estimate'}
                      </span>
                    )}
                  </div>
                  <div className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-50">
                    {range.display ?? 'Not rated'}
                  </div>
                  <p className="flex-1 text-xs leading-snug text-slate-600 dark:text-slate-300">
                    {cleanInlineCitationTokens(range.basis)}
                  </p>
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
            <div className="rounded-xl border border-slate-200/80 bg-slate-50/70 p-4 space-y-2 dark:border-white/10 dark:bg-[#161B27]">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-600 dark:text-slate-300">
                <DollarSign className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                Costs
              </div>
              <p className="text-xs leading-relaxed text-slate-900 dark:text-slate-100">
                {cleanInlineCitationTokens(v.costs.summary)}
              </p>
              {v.costs.tiers.length > 0 && (
                <ul className="space-y-1 text-[11.5px] text-slate-600 dark:text-slate-300">
                  {v.costs.tiers.map((t, i) => (
                    <li key={i} className="flex items-start gap-1.5">
                      <span className="mt-1.5 h-1 w-1 shrink-0 rounded-full bg-slate-400" />
                      <span>{cleanInlineCitationTokens(t)}</span>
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

            <div className="rounded-xl border border-rose-200/80 border-l-4 border-l-rose-500 bg-rose-50/60 p-4 space-y-2 dark:border-rose-500/25 dark:border-l-rose-400 dark:bg-rose-500/10">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-rose-700 dark:text-rose-300">
                <AlertOctagon className="h-3.5 w-3.5 text-rose-600 dark:text-rose-400" aria-hidden="true" />
                Biggest Blocker
              </div>
              <p className="text-xs leading-relaxed text-slate-900 dark:text-slate-100">
                {cleanInlineCitationTokens(v.biggestBlocker)}
              </p>
            </div>

            <div className="rounded-xl border border-indigo-200/80 border-l-4 border-l-indigo-500 bg-indigo-50/60 p-4 space-y-2 dark:border-indigo-500/25 dark:border-l-indigo-400 dark:bg-indigo-500/10">
              <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                <ArrowRight className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
                Recommended Next Action
              </div>
              <p className="text-xs leading-relaxed text-slate-900 dark:text-slate-100">
                {cleanInlineCitationTokens(v.nextAction)}
              </p>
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
                  Tier: {difficultyLabel} · Score: {evaluation.rubric.score ?? 'N/A'}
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
                  from verified boolean gates: never guessed by an LLM.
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
          </div>
        </section>

        {/* ================================================================
            2. INTERACTIVE USE-CASE TOGGLE
        ================================================================ */}
        <section
          aria-label="Interactive use-case evaluator"
          className="rounded-xl border border-slate-200/80 bg-white p-4 shadow-sm sm:p-5 dark:border-white/10 dark:bg-[#11141D] dark:ring-1 dark:ring-inset dark:ring-white/5"
        >
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="space-y-0.5">
              <div className="flex flex-wrap items-center gap-2">
                <SlidersHorizontal className="h-4 w-4 text-indigo-600 dark:text-indigo-400" aria-hidden="true" />
                <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                  Interactive Use-Case Simulator
                </h2>
                {isToggledFromBase && (
                  <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10.5px] font-medium text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300">
                    Live re-evaluation active
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Toggle audience and scope tier to instantly re-run{' '}
                <code className="font-mono text-[11px]">evaluateForUseCase()</code> against the
                base rubric and L1-L4 ladder.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5">
              <div
                role="group"
                aria-label="Audience toggle"
                className="inline-flex rounded-lg border border-slate-200/80 bg-slate-100/80 p-0.5 dark:border-white/10 dark:bg-[#161B27]"
              >
                {(['public', 'internal'] as const).map((aud) => (
                  <button
                    key={aud}
                    type="button"
                    onClick={() => setAudience(aud)}
                    className={cn(
                      'rounded-md px-3 py-1.5 text-xs font-medium transition-all duration-150 cursor-pointer',
                      audience === aud
                        ? 'bg-indigo-600 text-white shadow-xs dark:bg-indigo-500'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'
                    )}
                  >
                    {aud === 'public' ? 'Public (multi-tenant)' : 'Internal (single-org)'}
                  </button>
                ))}
              </div>

              <div
                role="group"
                aria-label="Scope tier toggle"
                className="inline-flex rounded-lg border border-slate-200/80 bg-slate-100/80 p-0.5 dark:border-white/10 dark:bg-[#161B27]"
              >
                {(['narrow', 'restricted'] as const).map((tier) => (
                  <button
                    key={tier}
                    type="button"
                    onClick={() => setScopeTier(tier)}
                    className={cn(
                      'rounded-md px-3 py-1.5 text-xs font-medium transition-all duration-150 cursor-pointer',
                      scopeTier === tier
                        ? 'bg-indigo-600 text-white shadow-xs dark:bg-indigo-500'
                        : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-slate-100'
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
                  className="text-xs font-medium text-indigo-600 hover:underline cursor-pointer dark:text-indigo-400"
                >
                  Reset
                </button>
              )}
            </div>
          </div>

          {/* 1-Line Inline "What Changed" Delta Callout */}
          <div className="mt-3 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200/80 bg-slate-50/70 px-3 py-2 text-xs text-slate-700 dark:border-white/10 dark:bg-[#161B27] dark:text-slate-300">
            <span className="shrink-0 rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold uppercase text-indigo-700 dark:bg-indigo-500/20 dark:text-indigo-300">
              {isToggledFromBase ? 'Delta' : 'Baseline'}
            </span>
            <span>
              {!isToggledFromBase
                ? `Showing baseline requirements (${guide.useCase.audience} + ${guide.useCase.scopeTier} scopes); toggle above to preview how gates and ladder rungs shift.`
                : audience === 'internal' && scopeTier === 'narrow'
                  ? 'Switching to Internal typically bypasses public listing review and reduces L3 blockers (confirm provider-specific org rules below; marked UNKNOWN where unpublished).'
                  : scopeTier === 'restricted'
                    ? 'Switching to Restricted scopes typically adds manual review, justification, or security assessment gates (check provider docs where delta is UNKNOWN).'
                    : `Re-evaluated for ${audience} + ${scopeTier} scopes using deterministic rubric gates.`}
            </span>
          </div>

          {/* Adjustment Notes explaining WHY difficulty/gates shifted */}
          {evaluation.adjustmentNotes.length > 0 && (
            <div className="mt-3.5 rounded-lg border border-indigo-200/70 bg-indigo-50/55 px-3.5 py-2.5 dark:border-indigo-500/25 dark:bg-indigo-500/10">
              <p className="mb-1 text-[10.5px] font-semibold uppercase tracking-wider text-indigo-700 dark:text-indigo-300">
                Why requirements look this way for {audience} + {scopeTier} scopes:
              </p>
              <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-300">
                {evaluation.adjustmentNotes.map((note, idx) => (
                  <li key={idx} className="flex items-start gap-2">
                    <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-indigo-500 dark:bg-indigo-400" />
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
                <p className="mt-1 text-slate-600">{cleanInlineCitationTokens(guide.scopeComparison.narrowNotes)}</p>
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
                <p className="mt-1 text-slate-600">{cleanInlineCitationTokens(guide.scopeComparison.restrictedNotes)}</p>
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
                <p className="mt-1 text-slate-600">{cleanInlineCitationTokens(guide.scopeComparison.internalNotes)}</p>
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
                <p className="mt-1 text-slate-600">{cleanInlineCitationTokens(guide.scopeComparison.publicNotes)}</p>
              </div>
            </div>
          )}
        </section>

        {/* ================================================================
            3. L1-L4 READINESS LADDER
        ================================================================ */}
        <section id="ladder" aria-labelledby="ladder-heading" className="space-y-4">
          <div>
            <h2 id="ladder-heading" className="text-lg font-semibold tracking-tight text-[#0F172A]">
              L1-L4 Readiness Ladder
            </h2>
            <p className="text-xs text-[#475569]">
              “Can test on my own account” and “ready for any external user in production” are
              reported separately.
            </p>
          </div>

          <div className="flex flex-col gap-3 lg:flex-row lg:items-stretch lg:gap-0">
            {evaluation.ladder.map((rung, idx) => {
              const meta = READINESS_RUNG_META[rung.id];
              const stStyle = RUNG_STATUS_STYLES[rung.status ?? 'unknown'];
              const rDiff = getDifficultyStyle(rung.difficulty ?? undefined);
              const StatusIcon =
                rung.status === 'ready'
                  ? CheckCircle2
                  : rung.status === 'conditional'
                    ? Clock
                    : rung.status === 'blocked'
                      ? Lock
                      : HelpCircle;
              const statusIconColor =
                rung.status === 'ready'
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : rung.status === 'conditional'
                    ? 'text-amber-600 dark:text-amber-400'
                    : rung.status === 'blocked'
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-slate-400';

              return (
                <div key={rung.id} className="flex flex-1 items-stretch">
                  <div className="flex w-full flex-col gap-3 rounded-xl border border-slate-200/80 bg-white p-4 shadow-sm dark:border-white/10 dark:bg-[#11141D] dark:ring-1 dark:ring-inset dark:ring-white/5">
                    <div className="flex items-start justify-between gap-2">
                      <span className="inline-flex items-center gap-1 rounded-md bg-indigo-600 px-2 py-0.5 font-mono text-xs font-semibold text-white dark:bg-indigo-500">
                        {meta.label}
                      </span>
                      <div className="flex flex-wrap justify-end gap-1">
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium',
                            stStyle.bg,
                            stStyle.text,
                            stStyle.border
                          )}
                        >
                          <StatusIcon className={cn('h-3 w-3 shrink-0', statusIconColor)} aria-hidden="true" />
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
                          {rung.difficulty ?? 'Not rated'}
                        </span>
                      </div>
                    </div>

                    <div>
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{rung.title}</h3>
                      <p className="mt-1 text-[11px] leading-snug text-slate-500 dark:text-slate-400">{rung.definition}</p>
                    </div>

                    <p className="text-xs leading-relaxed text-slate-600 dark:text-slate-300">
                      {cleanInlineCitationTokens(rung.summary)}
                    </p>

                    {rung.blockers.length > 0 && (
                      <div className="rounded-lg border border-rose-200/70 bg-rose-50/55 p-2.5 text-[11px] dark:border-rose-500/25 dark:bg-rose-500/10">
                        <div className="mb-1 font-semibold text-rose-700 dark:text-rose-300">Blockers</div>
                        <ul className="space-y-0.5 text-rose-900 dark:text-rose-200">
                          {rung.blockers.map((b, i) => (
                            <li key={i}>• {cleanInlineCitationTokens(b)}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {rung.prerequisites.length > 0 && (
                      <div className="text-[11px] text-slate-600 dark:text-slate-300">
                        <div className="mb-1 font-semibold text-slate-700 dark:text-slate-200">Prerequisites</div>
                        <ul className="space-y-0.5">
                          {rung.prerequisites.map((p, i) => (
                            <li key={i}>• {cleanInlineCitationTokens(p)}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="mt-auto border-t border-slate-100 pt-2.5 dark:border-white/10">
                      <EvidenceBadgeList
                        claimIds={rung.claimIds}
                        evidenceMap={evidenceMap}
                        compact
                        maxVisible={3}
                      />
                    </div>
                  </div>
                  {idx < evaluation.ladder.length - 1 && (
                    <div
                      aria-hidden="true"
                      className="hidden lg:flex w-4 shrink-0 items-center justify-center"
                    >
                      <span className={cn('h-0.5 w-full rounded-full', stStyle.connector)} />
                    </div>
                  )}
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
                    {cleanInlineCitationTokens(
                      guide.conceptClarification[key]?.trim() || meta.definition
                    )}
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
                            <p className="mt-1 leading-relaxed text-[#475569]">
                              {cleanInlineCitationTokens(p.detail)}
                            </p>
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
            7. NUMBERED SETUP STEPS (Interactive Checklist)
        ================================================================ */}
        <section id="steps" aria-labelledby="steps-heading" className="space-y-4">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 id="steps-heading" className="text-lg font-semibold tracking-tight text-slate-900 dark:text-slate-100">
                Numbered Setup Steps ({guide.steps.length})
              </h2>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                Honest ownership labels: <code className="font-mono">AGENT_DONE</code> always
                includes execution proof, <code className="font-mono">AGENT_CAN_DO</code> can be
                delegated to your coding agent, and <code className="font-mono">YOU</code> requires
                your account/action.
              </p>
            </div>
          </div>

          {/* Step Checklist Progress Bar */}
          {totalStepCount > 0 && (
            <div
              data-print-hidden="true"
              className="rounded-xl border border-slate-200/80 bg-white px-4 py-3 shadow-2xs dark:border-white/10 dark:bg-[#11141D] print:hidden"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                    {completedStepCount} of {totalStepCount} completed
                  </span>
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    Saved locally in your browser
                  </span>
                </div>
                {completedStepCount > 0 && (
                  <button
                    type="button"
                    onClick={resetChecklist}
                    className="text-[11px] font-medium text-indigo-600 underline hover:text-indigo-800 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 dark:text-indigo-400 dark:hover:text-indigo-300"
                  >
                    Reset progress
                  </button>
                )}
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-white/10">
                <div
                  className="h-full rounded-full bg-emerald-500 transition-all duration-200 ease-out dark:bg-emerald-400"
                  style={{ width: `${checklistPct}%` }}
                />
              </div>
            </div>
          )}

          <ol className="space-y-3.5">
            {guide.steps.map((step) => {
              const ownerStyle = OWNER_STYLES[step.owner];
              const conceptMeta = CONCEPT_DEFINITIONS[step.concept];
              const conceptAccent = CONCEPT_ACCENTS[step.concept];
              const consoleSafe = safeUrl(step.consoleUrl);
              const isChecked = checkedSteps.includes(step.number);
              const OwnerIcon =
                step.owner === 'AGENT_DONE'
                  ? CheckCircle2
                  : step.owner === 'AGENT_CAN_DO'
                    ? Bot
                    : User;

              return (
                <li
                  key={step.number}
                  className={cn(
                    'rounded-xl border p-4 shadow-2xs sm:p-5 space-y-3 transition-opacity duration-150',
                    isChecked
                      ? 'border-emerald-200/80 bg-emerald-50/25 opacity-80 dark:border-emerald-500/25 dark:bg-emerald-500/[0.04]'
                      : 'border-slate-200/80 bg-white dark:border-white/10 dark:bg-[#11141D]'
                  )}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2.5">
                    <div className="flex min-w-0 items-start gap-2.5">
                      <button
                        type="button"
                        role="checkbox"
                        aria-checked={isChecked}
                        aria-label={`Mark step ${step.number}: ${step.title} as ${isChecked ? 'incomplete' : 'complete'}`}
                        onClick={() => toggleStep(step.number)}
                        data-print-hidden="true"
                        className={cn(
                          'mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border font-mono text-xs font-semibold transition-all duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500/60 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-[#11141D] print:hidden',
                          isChecked
                            ? 'border-emerald-600 bg-emerald-600 text-white dark:border-emerald-500 dark:bg-emerald-500'
                            : 'border-slate-300 bg-white text-slate-500 hover:border-indigo-400 hover:text-indigo-600 dark:border-white/20 dark:bg-[#161B27] dark:text-slate-400 dark:hover:border-indigo-400'
                        )}
                      >
                        {isChecked ? <CheckCircle2 className="h-4 w-4" aria-hidden="true" /> : step.number}
                      </button>
                      <span className="hidden print:inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-900 font-mono text-xs font-semibold text-white">
                        {step.number}
                      </span>
                      <div className="min-w-0">
                        <h3
                          className={cn(
                            'text-sm font-semibold text-slate-900 dark:text-slate-100',
                            isChecked && 'line-through decoration-emerald-500/60'
                          )}
                        >
                          {step.title}
                        </h3>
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
                    <p className="text-xs leading-relaxed text-[#475569]">{sanitizeDisplayMessage(step.notes)}</p>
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
              Every template is stamped <code className="font-mono">DRAFT</code>: replace
              highlighted <mark className="rounded bg-amber-100 px-1 font-mono text-[11px] text-amber-950">[PLACEHOLDERS]</mark> before submitting to any provider portal.
            </p>
          </div>

          <DraftsTabbedViewer
            drafts={guide.drafts}
            onCopied={(title) => showToast(`Copied draft: ${title}`)}
          />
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

      {/* Desktop Sticky Section Jump Rail */}
      <aside className="hidden xl:block">
        <nav
          aria-label="On this page"
          className="sticky top-32 border-l border-slate-200 text-xs dark:border-white/10"
        >
          <p className="mb-2 pl-3.5 font-mono text-[10px] font-semibold uppercase tracking-wider text-slate-400 dark:text-slate-500">
            On this page
          </p>
          <div className="space-y-0.5">
            {[
              { id: 'verdict', href: '#verdict', label: 'Verdict' },
              { id: 'ladder', href: '#ladder', label: 'L1-L4 Ladder' },
              { id: 'concepts', href: '#concepts', label: '4 Concepts' },
              { id: 'managed-auth', href: '#managed-auth', label: 'Managed Auth' },
              { id: 'prerequisites', href: '#prerequisites', label: 'Prerequisites' },
              { id: 'steps', href: '#steps', label: `Steps (${guide.steps.length})` },
              { id: 'drafts', href: '#drafts', label: `Drafts (${guide.drafts.length})` },
              { id: 'gotchas', href: '#gotchas', label: `Gotchas (${guide.gotchas.length})` },
              { id: 'ledger', href: '#ledger', label: 'Verification & Sources' },
            ].map((sec) => {
              const isActive = activeSection === sec.id;
              return (
                <a
                  key={sec.href}
                  href={sec.href}
                  onClick={() => setActiveSection(sec.id)}
                  className={cn(
                    '-ml-px block border-l-2 py-1 pl-3.5 transition-colors duration-150',
                    isActive
                      ? 'border-indigo-600 font-medium text-indigo-700 dark:border-indigo-400 dark:text-indigo-300'
                      : 'border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-900 dark:text-slate-400 dark:hover:border-white/25 dark:hover:text-slate-100'
                  )}
                >
                  {sec.label}
                </a>
              );
            })}
          </div>
        </nav>
      </aside>
      </div>
    </div>
  );
}
