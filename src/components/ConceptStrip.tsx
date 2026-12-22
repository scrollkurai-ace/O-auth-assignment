import { AppWindow, Code2, KeyRound, Layers } from 'lucide-react';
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
}

export function ConceptStrip({ className }: ConceptStripProps) {
  return (
    <section
      aria-label="Four distinct OAuth concepts"
      className={cn(
        'rounded-xl border border-[#E5E7EB] bg-white p-4 sm:p-5',
        className
      )}
    >
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-500">
          Mental Model — 4 Concepts Kept Distinct Everywhere
        </h2>
        <span className="text-[11px] text-slate-500">
          Most OAuth confusion comes from conflating these layers
        </span>
      </div>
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
                <span className="text-[11px] font-mono text-slate-500">0{idx + 1}</span>
                <h3 className="text-xs font-semibold text-[#0F172A]">{meta.label}</h3>
              </div>
              <p className="text-[12px] leading-snug text-[#475569]">{meta.definition}</p>
            </div>
          );
        })}
      </div>
    </section>
  );
}
