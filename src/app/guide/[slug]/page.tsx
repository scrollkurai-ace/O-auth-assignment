import type { Metadata } from 'next';
import { getGuideBySlug, loadDemoGuideFile, loadSeedApps } from '@/lib/db';
import { GuideDetailView } from '@/components/GuideDetailView';
import { UninvestigatedGuideView } from '@/components/UninvestigatedGuideView';

export const dynamic = 'force-dynamic';

interface GuidePageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ useCase?: string }>;
}

async function resolveGuide(slug: string, useCaseKey?: string) {
  const safeSlug = decodeURIComponent(slug).toLowerCase().replace(/[^a-z0-9-]/g, '');
  if (!safeSlug) {
    return { slug, guide: null, source: null as 'db' | 'demo_seed' | null, seed: null };
  }

  const dbGuide = await getGuideBySlug(safeSlug, useCaseKey).catch(() => null);
  if (dbGuide) {
    return { slug: safeSlug, guide: dbGuide, source: 'db' as const, seed: null };
  }

  const demoGuide = loadDemoGuideFile(safeSlug);
  if (demoGuide) {
    return { slug: safeSlug, guide: demoGuide, source: 'demo_seed' as const, seed: null };
  }

  const seed = loadSeedApps().find((s) => s.slug === safeSlug) ?? null;
  return { slug: safeSlug, guide: null, source: null, seed };
}

export async function generateMetadata({ params, searchParams }: GuidePageProps): Promise<Metadata> {
  const { slug } = await params;
  const { useCase } = await searchParams;
  const { guide, seed } = await resolveGuide(slug, useCase);

  if (guide) {
    return {
      title: `${guide.appName} — ${guide.verdictCard.difficulty} (${guide.verdictCard.authType})`,
      description: guide.verdictCard.summary,
    };
  }

  const name = seed?.name ?? slug.replace(/-/g, ' ');
  return {
    title: `${name} — Not Yet Investigated`,
    description: `Run live OAuth readiness research and verification probes for ${name}.`,
  };
}

export default async function GuidePage({ params, searchParams }: GuidePageProps) {
  const { slug } = await params;
  const { useCase } = await searchParams;
  const resolved = await resolveGuide(slug, useCase);

  if (!resolved.guide || !resolved.source) {
    return <UninvestigatedGuideView slug={resolved.slug} seed={resolved.seed} />;
  }

  return <GuideDetailView initialGuide={resolved.guide} source={resolved.source} />;
}
