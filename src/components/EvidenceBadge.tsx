'use client';

import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FlaskConical,
  HelpCircle,
  Info,
  X,
  XCircle,
} from 'lucide-react';
import { isExcerptMatchedNotJudged } from '@/lib/rubric';
import type { EvidenceItem, EvidenceTag } from '@/lib/schema';
import { cn, formatDateShort, safeUrl } from '@/lib/utils';
import { EVIDENCE_STYLES } from './ui-tokens';

interface EvidenceBadgeProps {
  item: EvidenceItem;
  compact?: boolean;
}

/**
 * Interactive semantic pill for any EvidenceItem.
 * Clicking opens an accessible floating Evidence Inspector modal/drawer
 * so popovers are never clipped by table or card overflow containers.
 */
export function EvidenceBadge({ item, compact = false }: EvidenceBadgeProps) {
  const [open, setOpen] = useState(false);
  const style = EVIDENCE_STYLES[item.tag];

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const safeHref = safeUrl(item.sourceUrl);
  const probeSafeHref = safeUrl(item.probe?.url);

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen(true);
        }}
        title={`${item.tag}: ${item.claim}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={cn(
          'inline-flex items-center gap-1 rounded-full border font-mono font-medium transition-all cursor-pointer hover:shadow-xs hover:brightness-[0.97]',
          style.bg,
          style.text,
          style.border,
          compact ? 'px-1.5 py-0.5 text-[10px]' : 'px-2 py-0.5 text-[10.5px]'
        )}
      >
        <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', style.dot)} aria-hidden="true" />
        <span>{style.label}</span>
        {!compact && <span className="opacity-65">{item.id}</span>}
      </button>

      {open && (
        <div
          className="fixed inset-0 z-50 flex items-end justify-center bg-slate-950/35 p-0 backdrop-blur-[1px] sm:items-center sm:p-4"
          role="dialog"
          aria-modal="true"
          aria-label={`Evidence details for ${item.id}`}
          onClick={() => setOpen(false)}
        >
          <div
            className="max-h-[85vh] w-full max-w-xl overflow-y-auto rounded-t-2xl border border-[#E5E7EB] bg-white p-5 shadow-2xl sm:rounded-xl sm:p-6"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 pb-3.5">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 font-mono text-[11px] font-semibold',
                    style.bg,
                    style.text,
                    style.border
                  )}
                >
                  <span className={cn('h-1.5 w-1.5 rounded-full', style.dot)} aria-hidden="true" />
                  {style.label}
                </span>
                <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-700">
                  {item.id}
                </code>
                <span className="text-[11px] text-slate-500">
                  Checked {formatDateShort(item.retrievedAt)}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close evidence inspector"
                className="rounded-md p-1 text-slate-400 transition-colors hover:bg-slate-100 hover:text-slate-700 cursor-pointer"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-4 text-sm">
              <p className="rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
                <Info className="mr-1.5 inline h-3.5 w-3.5 text-slate-400" aria-hidden="true" />
                {style.description}
              </p>

              <div>
                <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Claim
                </h4>
                <p className="text-sm leading-relaxed text-[#0F172A]">{item.claim}</p>
              </div>

              {item.excerpt && (
                <div>
                  <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Verbatim Excerpt
                  </h4>
                  <blockquote className="rounded-lg border-l-3 border-blue-400 bg-blue-50/50 px-3.5 py-2.5 text-xs leading-relaxed text-slate-800">
                    “{item.excerpt}”
                  </blockquote>
                </div>
              )}

              {safeHref && (
                <div>
                  <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Source
                  </h4>
                  <a
                    href={safeHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex max-w-full items-center gap-1.5 break-all rounded-md border border-[#E5E7EB] bg-white px-2.5 py-1.5 text-xs font-medium text-blue-700 transition-colors hover:border-blue-300 hover:bg-blue-50/40"
                  >
                    <span className="truncate">{item.sourceTitle || safeHref}</span>
                    <ExternalLink className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  </a>
                  {item.sourceTitle && (
                    <p className="mt-1 break-all font-mono text-[10.5px] text-slate-500">
                      {safeHref}
                    </p>
                  )}
                </div>
              )}

              {item.verification && (
                <div className="rounded-lg border border-[#E5E7EB] bg-slate-50/70 p-3 space-y-2">
                  <h4 className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                    Automated Verification Checks
                  </h4>
                  <div className="flex flex-wrap gap-2 text-xs">
                    {typeof item.verification.excerptMatched === 'boolean' && (
                      <span
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium',
                          item.verification.excerptMatched
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                            : 'border-rose-200 bg-rose-50 text-rose-800'
                        )}
                      >
                        {item.verification.excerptMatched ? (
                          <CheckCircle2 className="h-3 w-3" />
                        ) : (
                          <XCircle className="h-3 w-3" />
                        )}
                        Substring {item.verification.excerptMatched ? 'matched' : 'mismatch'}
                      </span>
                    )}
                    {typeof item.verification.judgeSupported === 'boolean' ? (
                      <span
                        className={cn(
                          'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium',
                          item.verification.judgeSupported
                            ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                            : 'border-amber-200 bg-amber-50 text-amber-900'
                        )}
                      >
                        {item.verification.judgeSupported ? (
                          <CheckCircle2 className="h-3 w-3" />
                        ) : (
                          <AlertTriangle className="h-3 w-3" />
                        )}
                        Judge {item.verification.judgeSupported ? 'supported' : 'flagged/downgraded'}
                      </span>
                    ) : isExcerptMatchedNotJudged(item) ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-700">
                        <AlertTriangle className="h-3 w-3" />
                        excerpt matched, not judged
                      </span>
                    ) : null}
                    {item.verification.originalTag && item.verification.originalTag !== item.tag && (
                      <span className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2 py-0.5 font-mono text-[10.5px] text-amber-900">
                        Downgraded from {item.verification.originalTag}
                      </span>
                    )}
                  </div>
                  {item.verification.judgeNote && (
                    <p className="text-xs text-slate-700">{item.verification.judgeNote}</p>
                  )}
                  {item.verification.downgradeReason && (
                    <p className="text-xs text-amber-900">
                      <strong>Reason:</strong> {item.verification.downgradeReason}
                    </p>
                  )}
                </div>
              )}

              {item.probe && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-800">
                      <FlaskConical className="h-3.5 w-3.5" aria-hidden="true" />
                      Read-Only Probe ({item.probe.probeType})
                    </h4>
                    <span
                      className={cn(
                        'rounded-full px-2 py-0.5 font-mono text-[10.5px] font-semibold',
                        item.probe.ok
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-rose-100 text-rose-800'
                      )}
                    >
                      {item.probe.method}{' '}
                      {item.probe.statusCode !== null ? `HTTP ${item.probe.statusCode}` : 'No status'}
                    </span>
                  </div>
                  <div className="space-y-1 text-xs text-slate-700">
                    <p>
                      <strong className="text-[#0F172A]">Request:</strong>{' '}
                      <span className="font-mono text-[11px]">{item.probe.requestSummary}</span>
                    </p>
                    <p>
                      <strong className="text-[#0F172A]">Response:</strong>{' '}
                      {item.probe.responseSummary}
                    </p>
                    {probeSafeHref && (
                      <a
                        href={probeSafeHref}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 break-all font-mono text-[11px] text-emerald-800 underline"
                      >
                        {probeSafeHref}
                        <ExternalLink className="h-3 w-3 shrink-0" />
                      </a>
                    )}
                  </div>
                </div>
              )}

              {item.reasoning && (
                <div className="rounded-lg border border-violet-200 bg-violet-50/50 p-3">
                  <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-violet-800">
                    Inference Reasoning
                  </h4>
                  <p className="text-xs leading-relaxed text-violet-950">{item.reasoning}</p>
                </div>
              )}

              {item.howToVerify && (
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                  <h4 className="mb-1 inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
                    <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
                    How to Verify
                  </h4>
                  <p className="text-xs leading-relaxed text-slate-700">{item.howToVerify}</p>
                </div>
              )}

              {item.conflictWith && item.conflictWith.length > 0 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3">
                  <h4 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-amber-900">
                    Conflicting Claims
                  </h4>
                  <p className="text-xs text-amber-900">
                    Differs from:{' '}
                    {item.conflictWith.map((cid) => (
                      <code
                        key={cid}
                        className="mr-1 rounded bg-amber-100 px-1.5 py-0.5 font-mono text-[11px]"
                      >
                        {cid}
                      </code>
                    ))}
                    (official documentation takes precedence).
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}

interface EvidenceTagPillProps {
  tag: EvidenceTag;
  label?: string;
}

export function EvidenceTagPill({ tag, label }: EvidenceTagPillProps) {
  const style = EVIDENCE_STYLES[tag];
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10.5px] font-medium',
        style.bg,
        style.text,
        style.border
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', style.dot)} aria-hidden="true" />
      <span>{label ?? style.label}</span>
    </span>
  );
}

interface EvidenceBadgeListProps {
  claimIds: string[];
  evidenceMap: Map<string, EvidenceItem>;
  compact?: boolean;
  maxVisible?: number;
}

export function EvidenceBadgeList({
  claimIds,
  evidenceMap,
  compact = false,
  maxVisible = 6,
}: EvidenceBadgeListProps) {
  const [showAll, setShowAll] = useState(false);

  if (!claimIds || claimIds.length === 0) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full border border-dashed border-slate-300 bg-slate-50 px-2 py-0.5 font-mono text-[10px] text-slate-500">
        UNCITED
      </span>
    );
  }

  const visibleIds = showAll ? claimIds : claimIds.slice(0, maxVisible);
  const remaining = claimIds.length - visibleIds.length;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {visibleIds.map((id) => {
        const item = evidenceMap.get(id);
        if (!item) {
          return (
            <span
              key={id}
              className="inline-flex items-center rounded-full border border-rose-200 bg-rose-50 px-2 py-0.5 font-mono text-[10px] text-rose-700"
              title={`Missing evidence reference: ${id}`}
            >
              missing:{id}
            </span>
          );
        }
        return <EvidenceBadge key={id} item={item} compact={compact} />;
      })}
      {remaining > 0 && (
        <button
          type="button"
          onClick={() => setShowAll(true)}
          className="rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 font-mono text-[10px] text-slate-600 hover:bg-slate-100 cursor-pointer"
        >
          +{remaining} more
        </button>
      )}
    </div>
  );
}
