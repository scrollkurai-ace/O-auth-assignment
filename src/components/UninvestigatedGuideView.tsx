'use client';

import { useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, ExternalLink, Play, Search } from 'lucide-react';
import { DEFAULT_USE_CASE, type Guide, type SeedApp } from '@/lib/schema';
import { safeUrl } from '@/lib/utils';
import { LiveGenerationPanel } from './LiveGenerationPanel';
import { GuideDetailView } from './GuideDetailView';

interface UninvestigatedGuideViewProps {
  slug: string;
  seed?: SeedApp | null;
}

export function UninvestigatedGuideView({ slug, seed }: UninvestigatedGuideViewProps) {
  const [generatedGuide, setGeneratedGuide] = useState<Guide | null>(null);
  const [generating, setGenerating] = useState(false);

  if (generatedGuide) {
    return <GuideDetailView initialGuide={generatedGuide} source="db" />;
  }

  const displayName = seed?.name ?? slug.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const siteSafe = safeUrl(seed?.website);
  const docsSafe = safeUrl(seed?.docsHint);

  return (
    <div className="mx-auto max-w-4xl space-y-6 px-4 py-10 sm:px-6 lg:px-8">
      <Link
        href="/"
        className="inline-flex items-center gap-1.5 text-xs font-medium text-[#475569] hover:text-[#0F172A]"
      >
        <ArrowLeft className="h-3.5 w-3.5" />
        Back to Directory
      </Link>

      <div className="rounded-2xl border border-[#E5E7EB] bg-white p-6 shadow-xs sm:p-8">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-100 text-slate-500">
          <Search className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <h1 className="text-2xl font-semibold tracking-tight text-[#0F172A]">{displayName}</h1>
          <span className="rounded-full border border-slate-200 bg-slate-100 px-2.5 py-0.5 text-xs font-medium text-slate-600">
            Not Yet Investigated
          </span>
        </div>
        <p className="mt-2 max-w-2xl text-sm leading-relaxed text-[#475569]">
          No cached readiness guide exists yet for <strong className="text-[#0F172A]">{displayName}</strong>.
          Run a live investigation to fetch official documentation, verify verbatim excerpts, execute
          safe read-only discovery probes, and score OAuth readiness deterministically.
        </p>

        {(siteSafe || docsSafe || seed?.category) && (
          <div className="mt-4 flex flex-wrap items-center gap-2 text-xs">
            {seed?.category && (
              <span className="rounded-md bg-slate-100 px-2 py-1 text-slate-700">
                {seed.category}
              </span>
            )}
            {siteSafe && (
              <a
                href={siteSafe}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-[#E5E7EB] bg-white px-2 py-1 text-blue-700 hover:bg-blue-50"
              >
                {siteSafe.replace(/^https?:\/\//, '')}
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
            {docsSafe && (
              <a
                href={docsSafe}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-md border border-[#E5E7EB] bg-white px-2 py-1 text-blue-700 hover:bg-blue-50"
              >
                Docs hint
                <ExternalLink className="h-3 w-3" />
              </a>
            )}
          </div>
        )}

        {!generating && (
          <div className="mt-6 flex flex-wrap items-center gap-3">
            <button
              type="button"
              onClick={() => setGenerating(true)}
              className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm shadow-indigo-600/20 transition-all duration-150 hover:bg-indigo-700 active:scale-[0.99] cursor-pointer dark:bg-indigo-500 dark:hover:bg-indigo-400"
            >
              <Play className="h-3.5 w-3.5 fill-current" />
              Investigate {displayName} Now
            </button>
            <Link
              href="/"
              className="rounded-xl border border-[#E5E7EB] bg-white px-4 py-2.5 text-sm font-medium text-[#475569] hover:bg-slate-50"
            >
              Browse Demo Guides
            </Link>
          </div>
        )}
      </div>

      {generating && (
        <LiveGenerationPanel
          request={{
            query: seed?.name ?? displayName,
            slug,
            useCase: DEFAULT_USE_CASE,
            refresh: false,
          }}
          onClose={() => setGenerating(false)}
          onGuideReady={(g) => setGeneratedGuide(g)}
        />
      )}
    </div>
  );
}
