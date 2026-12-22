import { NextResponse } from 'next/server';
import { listDemoGuideFiles, listStoredGuides, loadSeedApps } from '@/lib/db';
import { mergeDirectoryEntries } from '@/lib/directory';

export const dynamic = 'force-dynamic';

export async function GET() {
  const seeds = loadSeedApps();
  const dbGuides = await listStoredGuides().catch(() => []);
  const demoFiles = listDemoGuideFiles();
  return NextResponse.json(mergeDirectoryEntries(seeds, dbGuides, demoFiles));
}
