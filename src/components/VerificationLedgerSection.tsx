'use client';

import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  FlaskConical,
  HelpCircle,
  Scale,
  Search,
  ShieldAlert,
  XCircle,
} from 'lucide-react';
import { isExcerptMatchedNotJudged } from '@/lib/rubric';
import type { EvidenceItem, EvidenceTag, Guide, GuideSource } from '@/lib/schema';
import { cn, formatDateShort, formatDuration, safeUrl, sanitizeDisplayMessage } from '@/lib/utils';
import { EvidenceBadge } from './EvidenceBadge';
import { EVIDENCE_STYLES } from './ui-tokens';

interface VerificationLedgerSectionProps {
  guide: Guide;
  evidenceMap: Map<string, EvidenceItem>;
}

const SOURCE_TYPE_META: Record<
  GuideSource['type'],
  { label: string; bg: string; text: string; border: string }
> = {
  official: {
    label: 'Official',
    bg: 'bg-blue-50',
    text: 'text-blue-800',
    border: 'border-blue-200',
  },
  third_party: {
    label: 'Third-Party',
    bg: 'bg-amber-50',
    text: 'text-amber-900',
    border: 'border-amber-200',
  },
  probe: {
    label: 'Probe',
    bg: 'bg-emerald-50',
    text: 'text-emerald-800',
    border: 'border-emerald-200',
  },
  composio: {
    label: 'Composio',
    bg: 'bg-violet-50',
    text: 'text-violet-800',
    border: 'border-violet-200',
  },
};

export function VerificationLedgerSection({
  guide,
  evidenceMap,
}: VerificationLedgerSectionProps) {
  const { verificationLedger, sources, evidence } = guide;
  const st = verificationLedger.stats;

  const [tagFilter, setTagFilter] = useState<'ALL' | EvidenceTag>('ALL');
  const [claimSearch, setClaimSearch] = useState('');
  const [sourceFilter, setSourceFilter] = useState<'all' | GuideSource['type']>('all');
  // Progressive disclosure drawers (default collapsed for calm primary scan path)
  const [probesOpen, setProbesOpen] = useState(false);
  const [sourcesOpen, setSourcesOpen] = useState(false);
  const [evidenceOpen, setEvidenceOpen] = useState(false);

  const tagCounts = useMemo(() => {
    const counts: Record<EvidenceTag, number> = {
      TESTED: 0,
      OFFICIAL: 0,
      THIRD_PARTY: 0,
      INFERRED: 0,
      UNKNOWN: 0,
    };
    for (const e of evidence) counts[e.tag] += 1;
    return counts;
  }, [evidence]);

  const filteredEvidence = useMemo(() => {
    const q = claimSearch.trim().toLowerCase();
    return evidence.filter((e) => {
      if (tagFilter !== 'ALL' && e.tag !== tagFilter) return false;
      if (!q) return true;
      return (
        e.id.toLowerCase().includes(q) ||
        e.claim.toLowerCase().includes(q) ||
        (e.excerpt ?? '').toLowerCase().includes(q) ||
        (e.sourceUrl ?? '').toLowerCase().includes(q)
      );
    });
  }, [evidence, tagFilter, claimSearch]);

  const filteredSources = useMemo(() => {
    if (sourceFilter === 'all') return sources;
    return sources.filter((s) => s.type === sourceFilter);
  }, [sources, sourceFilter]);

  return (
    <section id="ledger" aria-labelledby="ledger-heading" className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 id="ledger-heading" className="text-lg font-semibold tracking-tight text-[#0F172A]">
            Verification Ledger &amp; Sources
          </h2>
          <p className="text-xs text-[#475569]">
            Full audit trail: live probe results, excerpt checks, conflicts, open gaps, and source
            index.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {st.llmProvider && st.llmProvider !== 'none' && (
            <span
              className={cn(
                'rounded-full border px-2.5 py-1 font-mono text-[11px]',
                st.fallbackUsed
                  ? 'border-amber-200 bg-amber-50 text-amber-900'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-800'
              )}
            >
              LLM: {st.llmProvider}
              {st.fallbackUsed ? ' (fallback)' : ''}
              {st.searchGrounded === false ? ' · ungrounded' : st.searchGrounded ? ' · search-grounded' : ''}
            </span>
          )}
          {st.modelUsed && (
            <span className="rounded-full border border-slate-200 bg-white px-2.5 py-1 font-mono text-[11px] text-slate-600">
              Model: {st.modelUsed}
            </span>
          )}
        </div>
      </div>

      {/* Partial run warning */}
      {st.partial && (
        <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/80 p-4 text-xs text-amber-950">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" aria-hidden="true" />
          <div className="space-y-1">
            <p className="font-semibold">Partial verification run</p>
            <p className="leading-relaxed">
              Some stages hit walls, rate limits, or missing documentation. Affected claims are
              marked <code className="font-mono">UNKNOWN</code> with verification instructions rather
              than guessed.
            </p>
            {st.partialReasons.length > 0 && (
              <ul className="list-disc pl-5 space-y-0.5 text-amber-900">
                {st.partialReasons.map((r, i) => (
                  <li key={i}>{sanitizeDisplayMessage(r)}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      )}

      {/* Telemetry Stats Strip */}
      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
        {[
          { label: 'Pages read', value: st.pagesRead, sub: `${st.pagesBlocked} blocked` },
          {
            label: 'Claims extracted',
            value: st.claimsExtracted,
            sub: `${evidence.length} in ledger`,
          },
          {
            label: 'Excerpts verified',
            value: st.excerptsVerified,
            sub: `${st.excerptsFailed} failed`,
          },
          {
            label: 'Judge supported',
            value: st.judgeSupported,
            sub: `${st.judgeDowngraded} downgraded`,
          },
          {
            label: 'Probes run',
            value: st.probesRun,
            sub: `${st.probeErrors} errors · ${
              st.isStaticSnapshot || st.durationMs === null || (st.durationMs === 0 && !st.modelUsed)
                ? 'Not recorded (static snapshot)'
                : formatDuration(st.durationMs)
            }`,
          },
        ].map((item) => (
          <div
            key={item.label}
            className="rounded-xl border border-[#E5E7EB] bg-white px-3.5 py-3 shadow-2xs"
          >
            <div className="font-mono text-lg font-semibold tabular-nums text-[#0F172A]">
              {item.value}
            </div>
            <div className="text-xs font-medium text-slate-600">{item.label}</div>
            <div className="mt-0.5 font-mono text-[10.5px] text-slate-400">{item.sub}</div>
          </div>
        ))}
      </div>

      {/* Claim-to-Guide Integrity Funnel (reconciling buckets) */}
      {(() => {
        const extracted = st.claimsExtracted;
        const substrPassed = st.excerptsVerified;
        const substrFailed = st.excerptsFailed;
        const nonExcerpt = st.nonExcerptItems ?? 0;
        const recordedDropped = st.dropped ?? 0;
        const judgeConfirmed = st.judgeSupported;
        const judgeRejected = st.judgeRejected ?? st.judgeDowngraded;
        const judgeSkipped = st.judgeSkipped ?? Math.max(0, substrPassed - judgeConfirmed - judgeRejected);
        // Reconcile legacy rows stored before nonExcerptItems/dropped were tracked separately
        const reconciledLegacy = Math.max(0, extracted - substrPassed - substrFailed - nonExcerpt - recordedDropped);
        const displayNonExcerpt = nonExcerpt > 0 || recordedDropped > 0 ? nonExcerpt : reconciledLegacy;
        const displayDropped = recordedDropped;
        const steps = [
          {
            label: 'Extracted',
            value: extracted,
            tone: 'border-zinc-200 bg-white text-zinc-950 dark:border-white/10 dark:bg-[#11141D] dark:text-slate-100',
          },
          {
            label: 'Excerpt Matched',
            value: substrPassed,
            tone: 'border-blue-200 bg-blue-50/70 text-blue-900 dark:border-blue-500/30 dark:bg-blue-500/15 dark:text-blue-200',
          },
          {
            label: 'Judge Confirmed',
            value: judgeConfirmed,
            tone: 'border-emerald-200 bg-emerald-50/70 text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-200',
          },
          {
            label: 'Judge Skipped',
            value: judgeSkipped,
            tone: 'border-slate-200 bg-slate-50 text-slate-700 dark:border-white/10 dark:bg-white/5 dark:text-slate-300',
          },
          {
            label: 'Excerpt Fail / Judge Reject',
            value: substrFailed + judgeRejected,
            tone: 'border-amber-200 bg-amber-50/70 text-amber-950 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-200',
          },
          {
            label: 'Non-Excerpt / Dropped',
            value: displayNonExcerpt + displayDropped,
            tone: 'border-rose-200 bg-rose-50/60 text-rose-900 dark:border-rose-500/30 dark:bg-rose-500/15 dark:text-rose-200',
          },
        ];
        return (
          <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-2xs dark:border-white/10 dark:bg-[#11141D]">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-zinc-600 dark:text-slate-300">
                Claim-to-Guide Integrity Funnel
              </h3>
              <span className="font-mono text-[10.5px] text-zinc-400">
                {extracted === 0
                  ? 'No extracted doc claims'
                  : `${substrPassed} matched + ${substrFailed} failed + ${displayNonExcerpt} non-excerpt + ${displayDropped} dropped = ${extracted}`}
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
              {steps.map((s) => (
                <div
                  key={s.label}
                  className={cn(
                    'relative rounded-lg border px-2.5 py-2.5 text-center',
                    s.tone
                  )}
                >
                  <div className="font-mono text-xl font-semibold tabular-nums">{s.value}</div>
                  <div className="mt-0.5 text-[10.5px] font-medium leading-tight">{s.label}</div>
                </div>
              ))}
            </div>
            <p className="mt-2.5 text-[11px] text-zinc-500 dark:text-slate-400">
              Current ledger composition: <span className="font-mono">{tagCounts.TESTED}</span>{' '}
              TESTED · <span className="font-mono">{tagCounts.OFFICIAL}</span> OFFICIAL ·{' '}
              <span className="font-mono">{tagCounts.THIRD_PARTY}</span> THIRD_PARTY ·{' '}
              <span className="font-mono">{tagCounts.INFERRED}</span> INFERRED ·{' '}
              <span className="font-mono">{tagCounts.UNKNOWN}</span> UNKNOWN.
            </p>
            {substrPassed > 0 && judgeConfirmed === 0 && (
              <p className="mt-1.5 text-[11px] font-medium text-amber-800 dark:text-amber-300">
                Note: Excerpt substring matching ran, and {judgeSkipped} claim(s) did not complete LLM judge confirmation. These items are labeled excerpt-matched, not judge-verified.
              </p>
            )}
          </div>
        );
      })()}

      {/* Token & Cost strip (only when non-zero or cost known) */}
      {(st.inputTokens > 0 || st.outputTokens > 0 || st.estimatedCostUsd !== null) && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 rounded-lg border border-slate-200 bg-slate-50/70 px-4 py-2 font-mono text-[11px] text-slate-600">
          <span>Input tokens: {st.inputTokens.toLocaleString()}</span>
          <span>Output tokens: {st.outputTokens.toLocaleString()}</span>
          <span>
            Estimated cost:{' '}
            {st.estimatedCostUsd !== null ? `$${st.estimatedCostUsd.toFixed(4)}` : 'Not reported'}
          </span>
          <span>
            Duration:{' '}
            {st.isStaticSnapshot || st.durationMs === null || (st.durationMs === 0 && !st.modelUsed)
              ? 'Not recorded (static snapshot)'
              : formatDuration(st.durationMs)}
          </span>
        </div>
      )}

      {/* Uncited Flags */}
      {verificationLedger.uncitedFlags.length > 0 && (
        <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-4 text-xs text-rose-900">
          <div className="flex items-center gap-2 font-semibold">
            <ShieldAlert className="h-4 w-4 shrink-0 text-rose-600" aria-hidden="true" />
            <span>Uncited Flags ({verificationLedger.uncitedFlags.length})</span>
          </div>
          <ul className="mt-2 list-disc pl-5 space-y-1">
            {verificationLedger.uncitedFlags.map((flag, idx) => (
              <li key={idx}>{flag}</li>
            ))}
          </ul>
        </div>
      )}

      {/* Explicit Conflicts Table (Official beats Third-Party: never averaged!) */}
      {verificationLedger.conflicts.length > 0 && (
        <div className="overflow-hidden rounded-xl border border-amber-200 bg-white shadow-2xs">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200/80 bg-amber-50/70 px-4 py-3">
            <div className="flex items-center gap-2">
              <Scale className="h-4 w-4 text-amber-700" aria-hidden="true" />
              <h3 className="text-sm font-semibold text-amber-950">
                Source Conflicts (Official Docs Beat Third-Party: Never Averaged)
              </h3>
            </div>
            <span className="rounded-full border border-amber-300 bg-white px-2 py-0.5 font-mono text-[10.5px] font-medium text-amber-900">
              {verificationLedger.conflicts.length} recorded
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/70 text-[10.5px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="px-4 py-2.5">Topic</th>
                  <th className="px-4 py-2.5">Official Source</th>
                  <th className="px-4 py-2.5">Third-Party Claim(s)</th>
                  <th className="px-4 py-2.5">Resolution</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {verificationLedger.conflicts.map((conflict) => {
                  const officialEv = conflict.officialClaimId
                    ? evidenceMap.get(conflict.officialClaimId)
                    : undefined;
                  return (
                    <tr key={conflict.id} className="align-top">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-[#0F172A]">{conflict.topic}</div>
                        <p className="mt-1 text-slate-600">{conflict.summary}</p>
                      </td>
                      <td className="px-4 py-3">
                        {officialEv ? (
                          <div className="space-y-1">
                            <EvidenceBadge item={officialEv} compact />
                            <p className="text-slate-700">{officialEv.claim}</p>
                          </div>
                        ) : (
                          <span className="text-slate-400">No official claim</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="space-y-2">
                          {conflict.thirdPartyClaimIds.map((cid) => {
                            const tp = evidenceMap.get(cid);
                            return tp ? (
                              <div key={cid} className="space-y-1">
                                <EvidenceBadge item={tp} compact />
                                <p className="text-slate-600">{tp.claim}</p>
                              </div>
                            ) : (
                              <code key={cid} className="rounded bg-slate-100 px-1.5 py-0.5">
                                {cid}
                              </code>
                            );
                          })}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={cn(
                            'inline-flex whitespace-nowrap rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-semibold',
                            conflict.resolution === 'official_wins'
                              ? 'border-blue-200 bg-blue-50 text-blue-800'
                              : 'border-amber-200 bg-amber-50 text-amber-900'
                          )}
                        >
                          {conflict.resolution === 'official_wins' ? 'Official wins' : 'Unresolved'}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Tested Read-Only Probes Table (Progressive Disclosure Drawer) */}
      <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-2xs dark:border-white/10 dark:bg-[#11141D]">
        <button
          type="button"
          onClick={() => setProbesOpen((o) => !o)}
          aria-expanded={probesOpen}
          className="flex w-full flex-wrap items-center justify-between gap-2 bg-slate-50/70 px-4 py-3 text-left transition-colors hover:bg-indigo-50/40 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500/60 dark:bg-[#161B27] dark:hover:bg-indigo-500/10"
        >
          <div className="flex flex-wrap items-center gap-2">
            <FlaskConical className="h-4 w-4 text-teal-600 dark:text-teal-400" aria-hidden="true" />
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Live Read-Only Probes
            </h3>
            <span className="rounded-full border border-teal-200 bg-teal-50 px-2 py-0.5 font-mono text-[10.5px] font-medium text-teal-700 dark:border-teal-500/30 dark:bg-teal-500/15 dark:text-teal-300">
              {verificationLedger.testedItems.length} probes tested
            </span>
          </div>
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-slate-500 dark:text-slate-400">
            <span className="hidden sm:inline">Unauthenticated GET/HEAD discovery only</span>
            {probesOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </span>
        </button>
        {probesOpen && (
          <div className="border-t border-slate-200/80 dark:border-white/10">
        {verificationLedger.testedItems.length === 0 ? (
          <p className="px-4 py-6 text-xs text-slate-500">
            No live probes were recorded for this guide.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50/40 text-[10.5px] font-semibold uppercase tracking-wider text-slate-500">
                  <th className="px-4 py-2.5">Probe</th>
                  <th className="px-4 py-2.5">Status</th>
                  <th className="px-4 py-2.5">Target URL</th>
                  <th className="px-4 py-2.5">Summary</th>
                  <th className="px-4 py-2.5 hidden sm:table-cell">Tested</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {verificationLedger.testedItems.map((p, idx) => {
                  const safeHref = safeUrl(p.url);
                  return (
                    <tr key={`${p.probeType}-${idx}`} className="align-top">
                      <td className="px-4 py-3 whitespace-nowrap font-mono text-[11px] font-medium text-[#0F172A]">
                        {p.probeType}
                        <span className="ml-1.5 text-slate-400">{p.method}</span>
                      </td>
                      <td className="px-4 py-3 whitespace-nowrap">
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-semibold',
                            p.ok
                              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                              : 'border-rose-200 bg-rose-50 text-rose-800'
                          )}
                        >
                          {p.ok ? (
                            <CheckCircle2 className="h-3 w-3" />
                          ) : (
                            <XCircle className="h-3 w-3" />
                          )}
                          {p.statusCode !== null ? p.statusCode : 'ERR'}
                        </span>
                      </td>
                      <td className="px-4 py-3 max-w-xs break-all font-mono text-[10.5px]">
                        {safeHref ? (
                          <a
                            href={safeHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 text-blue-700 hover:underline"
                          >
                            <span>{safeHref}</span>
                            <ExternalLink className="h-3 w-3 shrink-0" />
                          </a>
                        ) : (
                          <span className="text-slate-500">{p.url}</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-slate-700">{p.responseSummary}</td>
                      <td className="px-4 py-3 hidden whitespace-nowrap font-mono text-[10.5px] text-slate-500 sm:table-cell">
                        {formatDateShort(p.testedAt)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
          </div>
        )}
      </div>

      {/* Dedicated "Could Not Verify (and How to Check)" block */}
      {(() => {
        const unknownItems = evidence.filter((e) => e.tag === 'UNKNOWN');
        return (
          <div className="rounded-xl border border-slate-300 bg-slate-50/70 p-4 shadow-2xs">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                <HelpCircle className="h-4 w-4 text-slate-500" aria-hidden="true" />
                Could Not Verify (and How to Check)
              </h3>
              <span className="rounded-full border border-slate-300 bg-white px-2 py-0.5 font-mono text-[10.5px] font-medium text-slate-700">
                {unknownItems.length} UNKNOWN · {verificationLedger.openQuestions.length} open
              </span>
            </div>
            {unknownItems.length === 0 && verificationLedger.openQuestions.length === 0 ? (
              <p className="text-xs text-slate-600">
                No explicit UNKNOWN items recorded for this snapshot. Verify dynamic UI steps inside
                the signed-in provider portal before shipping.
              </p>
            ) : (
              <div className="space-y-2.5">
                {unknownItems.map((u) => (
                  <div
                    key={u.id}
                    className="rounded-lg border border-slate-200 bg-white px-3.5 py-2.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <EvidenceBadge item={u} compact />
                      <span className="font-medium text-slate-900">{sanitizeDisplayMessage(u.claim)}</span>
                    </div>
                    {u.howToVerify && (
                      <p className="mt-1.5 text-slate-600">
                        <strong className="text-slate-800">How to check:</strong> {sanitizeDisplayMessage(u.howToVerify)}
                      </p>
                    )}
                  </div>
                ))}
                {verificationLedger.openQuestions.length > 0 && (
                  <ul className="space-y-1 pt-1 text-xs text-slate-700">
                    {verificationLedger.openQuestions.map((q, i) => (
                      <li key={i} className="flex items-start gap-2">
                        <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
                        <span>{sanitizeDisplayMessage(q)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        );
      })()}

      {/* Not Tested + Open Questions */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <div className="rounded-xl border border-[#E5E7EB] bg-white p-4 shadow-2xs">
          <h3 className="mb-2.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
            Not Tested (Out of Read-Only Scope)
          </h3>
          {verificationLedger.notTestedItems.length === 0 ? (
            <p className="text-xs text-slate-500">None listed.</p>
          ) : (
            <ul className="space-y-1.5 text-xs text-slate-700">
              {verificationLedger.notTestedItems.map((item, i) => (
                <li key={i} className="flex items-start gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-slate-300" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div className="rounded-xl border border-[#E5E7EB] bg-white p-4 shadow-2xs">
          <h3 className="mb-2.5 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-500">
            <HelpCircle className="h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
            Open Questions &amp; Gaps
          </h3>
          {verificationLedger.openQuestions.length === 0 ? (
            <p className="text-xs text-slate-500">No open questions flagged.</p>
          ) : (
            <ul className="space-y-1.5 text-xs text-slate-700">
              {verificationLedger.openQuestions.map((q, i) => (
                <li key={i} className="flex items-start gap-2">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-amber-400" />
                  <span>{sanitizeDisplayMessage(q)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      {/* Sources Directory (Progressive Disclosure Drawer) */}
      <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-2xs dark:border-white/10 dark:bg-[#11141D]">
        <button
          type="button"
          onClick={() => setSourcesOpen((o) => !o)}
          aria-expanded={sourcesOpen}
          className="flex w-full flex-wrap items-center justify-between gap-2 bg-slate-50/70 px-4 py-3 text-left transition-colors hover:bg-indigo-50/40 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500/60 dark:bg-[#161B27] dark:hover:bg-indigo-500/10"
        >
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">Sources Directory</h3>
            <span className="rounded-full border border-indigo-200 bg-indigo-50 px-2 py-0.5 font-mono text-[10.5px] font-medium text-indigo-700 dark:border-indigo-500/30 dark:bg-indigo-500/15 dark:text-indigo-300">
              {sources.length} sources indexed
            </span>
          </div>
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
            <span>{sourcesOpen ? 'Hide' : 'Inspect'}</span>
            {sourcesOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </span>
        </button>
        {sourcesOpen && (
        <>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-b border-slate-200/80 bg-slate-50/50 px-4 py-2.5 dark:border-white/10 dark:bg-[#141824]">
          <span className="text-[11px] text-slate-500 dark:text-slate-400">Filter by source type</span>
          <div className="flex flex-wrap items-center gap-1">
            {(['all', 'official', 'third_party', 'probe', 'composio'] as const).map((t) => (
              <button
                key={t}
                type="button"
                onClick={() => setSourceFilter(t)}
                className={cn(
                  'rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors cursor-pointer',
                  sourceFilter === t
                    ? 'border-indigo-600 bg-indigo-600 text-white dark:border-indigo-500 dark:bg-indigo-500'
                    : 'border-slate-200 bg-white text-slate-600 hover:text-slate-900 dark:border-white/10 dark:bg-[#11141D] dark:text-slate-300'
                )}
              >
                {t === 'all' ? 'All' : SOURCE_TYPE_META[t].label}
              </button>
            ))}
          </div>
        </div>
        <div className="divide-y divide-slate-100">
          {filteredSources.length === 0 ? (
            <p className="px-4 py-5 text-xs text-slate-500">No sources match this filter.</p>
          ) : (
            filteredSources.map((src, idx) => {
              const meta = SOURCE_TYPE_META[src.type];
              const safeHref = safeUrl(src.url);
              return (
                <div
                  key={`${src.url}-${idx}`}
                  className="flex flex-col gap-1.5 px-4 py-3 text-xs sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          'rounded-full border px-2 py-0.5 text-[10px] font-medium',
                          meta.bg,
                          meta.text,
                          meta.border
                        )}
                      >
                        {meta.label}
                      </span>
                      {safeHref ? (
                        <a
                          href={safeHref}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex min-w-0 items-center gap-1 font-medium text-blue-700 hover:underline"
                        >
                          <span className="truncate">{src.title || safeHref}</span>
                          <ExternalLink className="h-3 w-3 shrink-0" />
                        </a>
                      ) : (
                        <span className="font-medium text-slate-700">{src.title || src.url}</span>
                      )}
                    </div>
                    <p className="truncate font-mono text-[10.5px] text-slate-400">{src.url}</p>
                    {src.blockedReason && (
                      <p className="text-[11px] text-amber-800">Blocked: {src.blockedReason}</p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-3 font-mono text-[10.5px] text-slate-500">
                    <span>{src.excerptCount} excerpts</span>
                    <span>{formatDateShort(src.retrievedAt)}</span>
                  </div>
                </div>
              );
            })
          )}
        </div>
        </>
        )}
      </div>

      {/* Full Evidence Explorer (Progressive Disclosure Drawer) */}
      <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-2xs dark:border-white/10 dark:bg-[#11141D]">
        <button
          type="button"
          onClick={() => setEvidenceOpen((o) => !o)}
          aria-expanded={evidenceOpen}
          className="flex w-full flex-wrap items-center justify-between gap-2 bg-slate-50/70 px-4 py-3 text-left transition-colors hover:bg-indigo-50/40 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-indigo-500/60 dark:bg-[#161B27] dark:hover:bg-indigo-500/10"
        >
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">
              Evidence Explorer &amp; Verbatim Excerpts
            </h3>
            <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-mono text-[10.5px] font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300">
              {st.claimsExtracted > 0
                ? st.judgeSupported > 0
                  ? `${st.judgeSupported}/${st.claimsExtracted} judge-confirmed`
                  : st.excerptsVerified > 0
                    ? `${st.excerptsVerified}/${st.claimsExtracted} excerpt matched, not judged`
                    : `${st.claimsExtracted} claims (unverified)`
                : `${evidence.length} items`}
            </span>
          </div>
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 dark:text-slate-400">
            <span>{evidenceOpen ? 'Hide' : 'Inspect'}</span>
            {evidenceOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </span>
        </button>
        {evidenceOpen && (
        <>
        <div className="space-y-3 border-t border-b border-slate-200/80 bg-slate-50/50 px-4 py-3 dark:border-white/10 dark:bg-[#141824]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
              Showing {filteredEvidence.length} of {evidence.length} claims
            </span>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Click any pill anywhere on this page to inspect verbatim excerpts &amp; checks
            </span>
          </div>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setTagFilter('ALL')}
                className={cn(
                  'rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] font-medium cursor-pointer',
                  tagFilter === 'ALL'
                    ? 'border-[#0F172A] bg-[#0F172A] text-white'
                    : 'border-slate-200 bg-white text-slate-600'
                )}
              >
                ALL ({evidence.length})
              </button>
              {(['TESTED', 'OFFICIAL', 'THIRD_PARTY', 'INFERRED', 'UNKNOWN'] as const).map(
                (tag) => {
                  const s = EVIDENCE_STYLES[tag];
                  const active = tagFilter === tag;
                  return (
                    <button
                      key={tag}
                      type="button"
                      onClick={() => setTagFilter(tag)}
                      className={cn(
                        'rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] font-medium transition-colors cursor-pointer',
                        active
                          ? cn(s.bg, s.text, s.border, 'ring-2 ring-offset-0 ring-slate-900/15')
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                      )}
                    >
                      {tag} ({tagCounts[tag]})
                    </button>
                  );
                }
              )}
            </div>
            <div className="relative sm:w-64">
              <Search
                className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400"
                aria-hidden="true"
              />
              <input
                type="search"
                value={claimSearch}
                onChange={(e) => setClaimSearch(e.target.value)}
                placeholder="Search claims or excerpts…"
                aria-label="Search evidence claims"
                className="w-full rounded-lg border border-slate-200 bg-white py-1.5 pl-8 pr-2.5 text-xs text-[#0F172A] placeholder:text-slate-400 focus:border-blue-500 focus:outline-none"
              />
            </div>
          </div>
        </div>

        <div className="max-h-[32rem] divide-y divide-slate-100 overflow-y-auto">
          {filteredEvidence.length === 0 ? (
            <p className="px-4 py-6 text-center text-xs text-slate-500">
              No evidence items match your filter.
            </p>
          ) : (
            filteredEvidence.map((item) => {
              const safeHref = safeUrl(item.sourceUrl);
              return (
                <div key={item.id} className="space-y-1.5 px-4 py-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <EvidenceBadge item={item} />
                      {isExcerptMatchedNotJudged(item) && (
                        <span className="rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 font-mono text-[10px] font-medium text-slate-700">
                          excerpt matched, not judged
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[10.5px] text-slate-400">
                      {formatDateShort(item.retrievedAt)}
                    </span>
                  </div>
                  <p className="text-[#0F172A] leading-relaxed">{item.claim}</p>
                  {item.excerpt && (
                    <blockquote className="border-l-2 border-slate-300 pl-2.5 text-[11.5px] italic text-slate-600">
                      “{item.excerpt}”
                    </blockquote>
                  )}
                  {item.tag === 'UNKNOWN' && item.howToVerify && (
                    <p className="text-[11px] text-slate-600">
                      <strong className="text-slate-800">How to verify:</strong> {item.howToVerify}
                    </p>
                  )}
                  {safeHref && (
                    <a
                      href={safeHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 break-all font-mono text-[10.5px] text-blue-700 hover:underline"
                    >
                      {item.sourceTitle || safeHref}
                      <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                    </a>
                  )}
                </div>
              );
            })
          )}
        </div>
        </>
        )}
      </div>
    </section>
  );
}
