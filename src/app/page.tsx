import { listDemoGuideFiles, listStoredGuides, loadSeedApps } from '@/lib/db';
import type { GuidesListResponse, MergedAppEntry } from '@/lib/api-contracts';
import { HomeDirectory } from '@/components/HomeDirectory';

export const dynamic = 'force-dynamic';

async function loadMergedDirectory(): Promise<GuidesListResponse> {
  const seeds = loadSeedApps();
  const dbGuides = await listStoredGuides().catch(() => []);
  const demoFiles = listDemoGuideFiles();

  // Precedence: DB stored guide > demo seed file > seed-apps.json placeholder
  const bestGuideBySlug = new Map<
    string,
    {
      appName: string;
      authType: string;
      difficulty: string | null;
      provenance: MergedAppEntry['status'];
      useCaseKey: string;
      updatedAt: string;
      ladderPreview?: MergedAppEntry['ladderPreview'];
      handsOnPreview?: string | null;
      waitPreview?: string | null;
    }
  >();

  for (const d of demoFiles) {
    bestGuideBySlug.set(d.slug, d);
  }
  for (const g of dbGuides) {
    const existing = bestGuideBySlug.get(g.slug);
    if (!existing || g.updatedAt >= existing.updatedAt || g.provenance === 'human_verified') {
      bestGuideBySlug.set(g.slug, g);
    }
  }

  const seen = new Set<string>();
  const apps: MergedAppEntry[] = [];

  for (const s of seeds) {
    seen.add(s.slug);
    const g = bestGuideBySlug.get(s.slug);
    apps.push({
      slug: s.slug,
      name: s.name,
      category: s.category,
      website: s.website,
      docsHint: s.docsHint,
      tier: s.tier,
      status: g ? g.provenance : 'not_yet_investigated',
      authType: g?.authType,
      difficulty: g?.difficulty,
      useCaseKey: g?.useCaseKey,
      updatedAt: g?.updatedAt,
      shortNote: s.shortNote,
      ladderPreview: g?.ladderPreview,
      handsOnPreview: g?.handsOnPreview,
      waitPreview: g?.waitPreview,
    });
  }

  for (const [slug, g] of bestGuideBySlug.entries()) {
    if (seen.has(slug)) continue;
    apps.push({
      slug,
      name: g.appName,
      category: 'Custom',
      website: '',
      tier: 'custom',
      status: g.provenance,
      authType: g.authType,
      difficulty: g.difficulty,
      useCaseKey: g.useCaseKey,
      updatedAt: g.updatedAt,
      ladderPreview: g.ladderPreview,
      handsOnPreview: g.handsOnPreview,
      waitPreview: g.waitPreview,
    });
  }

  const counts = {
    total: apps.length,
    humanVerified: apps.filter((a) => a.status === 'human_verified').length,
    agentGenerated: apps.filter((a) => a.status === 'agent_generated').length,
    notYetInvestigated: apps.filter((a) => a.status === 'not_yet_investigated').length,
  };

  return { apps, counts };
}

export default async function HomePage() {
  const initialData = await loadMergedDirectory();
  return <HomeDirectory initialData={initialData} />;
}
