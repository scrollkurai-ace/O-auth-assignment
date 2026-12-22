'use client';

import { useState } from 'react';
import { AlertTriangle, FileText } from 'lucide-react';
import type { CopyDraft } from '@/lib/schema';
import { cn } from '@/lib/utils';
import { CopyButton } from './CopyButton';
import { renderWithPlaceholders } from './ui-tokens';

interface DraftsTabbedViewerProps {
  drafts: CopyDraft[];
  onCopied: (title: string) => void;
}

const KIND_LABELS: Record<CopyDraft['kind'], string> = {
  redirect_uri: 'Redirect URI',
  scope_justification: 'Scope Justifications',
  privacy_clause: 'Privacy Clause',
  reviewer_instructions: 'Reviewer Notes',
  other: 'Template',
};

export function DraftsTabbedViewer({ drafts, onCopied }: DraftsTabbedViewerProps) {
  const [activeId, setActiveId] = useState<string>(drafts[0]?.id ?? '');

  if (drafts.length === 0) {
    return (
      <p className="rounded-xl border border-zinc-200 bg-white px-4 py-6 text-xs text-zinc-500">
        No draft templates needed for this provider.
      </p>
    );
  }

  const active = drafts.find((d) => d.id === activeId) ?? drafts[0];

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200/80 bg-white shadow-sm dark:border-white/10 dark:bg-[#11141D] dark:ring-1 dark:ring-inset dark:ring-white/5">
      {/* Banner */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200/80 bg-amber-50/75 px-4 py-2 text-xs text-amber-950 dark:border-amber-500/25 dark:bg-amber-500/10 dark:text-amber-200">
        <span className="inline-flex items-center gap-1.5 font-medium">
          <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" aria-hidden="true" />
          <span>
            <strong className="font-mono">DRAFT</strong>: Replace highlighted{' '}
            <code className="rounded bg-amber-100 px-1 font-mono text-[11px] text-amber-900 dark:bg-amber-500/20 dark:text-amber-200">[PLACEHOLDERS]</code>{' '}
            before submitting to any provider portal.
          </span>
        </span>
      </div>

      {/* Tab Strip */}
      <div
        role="tablist"
        aria-label="Draft templates"
        className="flex flex-wrap gap-1.5 border-b border-slate-200/80 bg-slate-50/80 px-3 py-2 dark:border-white/10 dark:bg-[#161B27]"
      >
        {drafts.map((draft) => {
          const isSelected = draft.id === active.id;
          return (
            <button
              key={draft.id}
              type="button"
              role="tab"
              aria-selected={isSelected}
              onClick={() => setActiveId(draft.id)}
              className={cn(
                'inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-left text-xs font-medium transition-all duration-150 cursor-pointer',
                isSelected
                  ? 'border-indigo-600 bg-indigo-600 text-white shadow-xs dark:border-indigo-500 dark:bg-indigo-500 dark:text-white'
                  : 'border-slate-200/90 bg-white text-slate-600 hover:border-indigo-300 hover:text-indigo-700 dark:border-white/10 dark:bg-[#11141D] dark:text-slate-300 dark:hover:border-indigo-500/40 dark:hover:text-indigo-300'
              )}
            >
              <FileText className="h-3 w-3 shrink-0 opacity-75" aria-hidden="true" />
              <span>{draft.title || KIND_LABELS[draft.kind]}</span>
            </button>
          );
        })}
      </div>

      {/* Active Draft Panel */}
      <div role="tabpanel" className="space-y-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{active.title}</h3>
            <span className="rounded border border-slate-200 bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600 dark:border-white/10 dark:bg-white/10 dark:text-slate-300">
              {KIND_LABELS[active.kind]}
            </span>
            <span className="rounded border border-amber-300/80 bg-amber-100 px-1.5 py-0.5 font-mono text-[9.5px] font-bold tracking-wider text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/20 dark:text-amber-300">
              {active.status}
            </span>
          </div>
          <CopyButton
            getText={() => active.content}
            label="Copy draft"
            copiedLabel="Copied!"
            onCopied={() => onCopied(active.title)}
          />
        </div>

        {active.placeholders.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="text-slate-500 dark:text-slate-400">Replace:</span>
            {active.placeholders.map((ph) => (
              <code
                key={ph}
                className="rounded border border-amber-200 bg-amber-50 px-1.5 py-0.5 font-mono text-[10.5px] font-medium text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/15 dark:text-amber-300"
              >
                {ph}
              </code>
            ))}
          </div>
        )}

        <pre className="overflow-x-auto whitespace-pre-wrap [overflow-wrap:anywhere] rounded-xl border border-slate-800 bg-slate-900 p-4 font-mono text-xs leading-relaxed text-slate-100 shadow-inner dark:border-white/10 dark:bg-[#0B0E17]">
          <code>{renderWithPlaceholders(active.content)}</code>
        </pre>

        {active.note && <p className="text-xs text-slate-600 dark:text-slate-400">{active.note}</p>}
      </div>
    </div>
  );
}
