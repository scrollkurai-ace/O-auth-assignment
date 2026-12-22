import { listDemoGuideFiles, listStoredGuides, loadSeedApps } from '@/lib/db';
import { mergeDirectoryEntries } from '@/lib/directory';
import type { GuidesListResponse } from '@/lib/api-contracts';
import { HomeDirectory } from '@/components/HomeDirectory';

export const dynamic = 'force-dynamic';

async function loadMergedDirectory(): Promise<GuidesListResponse> {
  const seeds = loadSeedApps();
  const dbGuides = await listStoredGuides().catch(() => []);
  const demoFiles = listDemoGuideFiles();
  return mergeDirectoryEntries(seeds, dbGuides, demoFiles);
}

export default async function HomePage() {
  const initialData = await loadMergedDirectory();
  return <HomeDirectory initialData={initialData} />;
}
