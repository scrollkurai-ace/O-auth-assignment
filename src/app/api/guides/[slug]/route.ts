import { NextRequest, NextResponse } from 'next/server';
import { getGuideBySlug, loadDemoGuideFile, loadSeedApps } from '@/lib/db';
import type { GuideGetResponse } from '@/lib/api-contracts';

export const dynamic = 'force-dynamic';

export async function GET(
  req: NextRequest,
  context: { params: Promise<{ slug: string }> }
) {
  const { slug } = await context.params;
  const normalizedSlug = slug.trim().toLowerCase();
  if (!/^[a-z0-9-]+$/.test(normalizedSlug)) {
    return NextResponse.json({ error: 'Invalid slug format' }, { status: 400 });
  }

  const useCaseKey = req.nextUrl.searchParams.get('useCase') || undefined;

  const dbGuide = await getGuideBySlug(normalizedSlug, useCaseKey).catch(() => null);
  if (dbGuide) {
    const payload: GuideGetResponse = { guide: dbGuide, source: 'db' };
    return NextResponse.json(payload);
  }

  const demoGuide = loadDemoGuideFile(normalizedSlug);
  if (demoGuide) {
    const payload: GuideGetResponse = { guide: demoGuide, source: 'demo_seed' };
    return NextResponse.json(payload);
  }

  const seed = loadSeedApps().find((a) => a.slug === normalizedSlug);
  return NextResponse.json(
    {
      error: 'Guide not generated yet',
      slug: normalizedSlug,
      seed,
    },
    { status: 404 }
  );
}
