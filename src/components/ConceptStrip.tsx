'use client';

import { useState } from 'react';
import { AppWindow, ChevronDown, ChevronUp, Code2, Info, KeyRound, Layers } from 'lucide-react';
import { CONCEPT_DEFINITIONS, type ConceptKey } from '@/lib/schema';
import { CONCEPT_ACCENTS } from './ui-tokens';
import { cn } from '@/lib/utils';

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

interface ConceptStripProps {
  className?: string;
  defaultOpen?: boolean;
}

export function ConceptStrip({ className, defaultOpen = false }: ConceptStripProps) {
  const [open, setOpen] = useState(defaultOpen);

  return (
    <section
      aria-label="Four distinct OAuth concepts"
      className={cn(
        'rounded-xl border border-slate-200/80 bg-white shadow-sm dark:border-white/10 dark:bg-[#11141D] dark:ring-1 dark:ring-inset dark:ring-white/5',
        className
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-3 px-4 py-2.5 text-left transition-colors duration-150 hover:bg-indigo-50/40 rounded-xl cursor-pointer dark:hover:bg-indigo-500/10"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-2 text-xs">
          <Info className="h-3.5 w-3.5 shrink-0 text-indigo-500 dark:text-indigo-400" aria-hidden="true" />
          <span className="font-semibold text-slate-900 dark:text-slate-100">
            4-Concept Mental Model
          </span>
          <span className="hidden text-slate-500 sm:inline dark:text-slate-400">
            Provider OAuth App vs Integration vs User Connection vs Managed Auth
          </span>
        </span>
        <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-medium text-indigo-600 dark:text-indigo-400">
          <span>{open ? 'Hide' : 'Explain'}</span>
          {open ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </span>
      </button>
      {open && (
        <div className="border-t border-slate-200/80 p-4 dark:border-white/10">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {CONCEPT_ORDER.map((key, idx) => {
              const meta = CONCEPT_DEFINITIONS[key];
              const Icon = CONCEPT_ICONS[key];
              const accent = CONCEPT_ACCENTS[key];
              return (
                <div
                  key={key}
                  className={cn(
                    'flex flex-col gap-1.5 rounded-lg border p-3 transition-colors',
                    accent.border,
                    accent.bg
                  )}
                >
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        'flex h-6 w-6 shrink-0 items-center justify-center rounded-md',
                        accent.badgeBg
                      )}
                    >
                      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                    </span>
                    <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">0{idx + 1}</span>
                    <h3 className="text-xs font-semibold text-slate-900 dark:text-slate-100">{meta.label}</h3>
                  </div>
                  <p className="text-[12px] leading-snug text-slate-600 dark:text-slate-300">{meta.definition}</p>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
