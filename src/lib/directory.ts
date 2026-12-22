import type { GuidesListResponse, LadderPreviewDot, MergedAppEntry } from './api-contracts';
import type { GuideProvenance, RunState, SeedApp } from './schema';

export interface GuideSummaryLike {
  slug: string;
  useCaseKey: string;
  appName: string;
  domain?: string | null;
  authType: string;
  difficulty: string | null;
  provenance: GuideProvenance;
  reviewedBy?: string | null;
  reviewedAt?: string | null;
  runState?: RunState;
  partial?: boolean;
  rated?: boolean;
  pagesRead?: number;
  claimsExtracted?: number;
  updatedAt: string;
  ladderPreview?: LadderPreviewDot[];
  handsOnPreview?: string | null;
  waitPreview?: string | null;
}

function effectiveProvenance(g: GuideSummaryLike): GuideProvenance {
  if (g.provenance === 'human_verified') {
    if (g.reviewedBy?.trim() && g.reviewedAt?.trim()) {
      return 'human_verified';
    }
    return 'agent_generated';
  }
  return g.provenance;
}

function isEntryRated(g: GuideSummaryLike): boolean {
  if (g.rated === false || g.difficulty === null) return false;
  if (g.partial === true || g.runState === 'partial' || g.runState === 'failed') return false;
  if (g.authType === 'unknown') return false;
  if (typeof g.pagesRead === 'number' && g.pagesRead <= 0) return false;
  return Boolean(g.rated ?? (g.difficulty && g.runState === 'complete'));
}

function effectiveRunState(g: GuideSummaryLike): RunState {
  if (g.runState) return g.runState;
  if (g.partial) return 'partial';
  if (g.difficulty === null || g.rated === false) return 'partial';
  return 'complete';
}

function shouldPreferIncoming(existing: GuideSummaryLike, incoming: GuideSummaryLike): boolean {
  const existingRated = isEntryRated(existing);
  const incomingRated = isEntryRated(incoming);
  if (existingRated && !incomingRated) return false;
  if (!existingRated && incomingRated) return true;
  if (effectiveProvenance(incoming) === 'human_verified' && effectiveProvenance(existing) !== 'human_verified') {
    return true;
  }
  return incoming.updatedAt >= existing.updatedAt;
}

/**
 * Pure directory merger shared by `/` and `/api/guides`.
 * Never marks partial/failed/unrated guides as rated/ready, never infers
 * human_verified without reviewer+date, and preserves custom domains (e.g., dub.co).
 */
export function mergeDirectoryEntries(
  seeds: SeedApp[],
  dbGuides: GuideSummaryLike[],
  demoFiles: GuideSummaryLike[]
): GuidesListResponse {
  const bestGuideBySlug = new Map<string, GuideSummaryLike>();

  for (const d of demoFiles) {
    bestGuideBySlug.set(d.slug, d);
  }
  for (const g of dbGuides) {
    const existing = bestGuideBySlug.get(g.slug);
    if (!existing || shouldPreferIncoming(existing, g)) {
      bestGuideBySlug.set(g.slug, g);
    }
  }

  const seen = new Set<string>();
  const apps: MergedAppEntry[] = [];

  for (const s of seeds) {
    seen.add(s.slug);
    const g = bestGuideBySlug.get(s.slug);
    const rated = g ? isEntryRated(g) : false;
    const runState = g ? effectiveRunState(g) : undefined;
    apps.push({
      slug: s.slug,
      name: s.name,
      category: s.category,
      website: s.website,
      domain: g?.domain ?? null,
      docsHint: s.docsHint,
      tier: s.tier,
      status: g ? effectiveProvenance(g) : 'not_yet_investigated',
      authType: g?.authType,
      difficulty: g ? (rated ? g.difficulty : null) : undefined,
      rated: g ? rated : undefined,
      partial: g ? Boolean(g.partial || runState !== 'complete') : undefined,
      runState,
      pagesRead: g?.pagesRead,
      claimsExtracted: g?.claimsExtracted,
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
    const rated = isEntryRated(g);
    const runState = effectiveRunState(g);
    const website = g.domain ? (g.domain.startsWith('http') ? g.domain : `https://${g.domain}`) : '';
    apps.push({
      slug,
      name: g.appName,
      category: 'Custom',
      website,
      domain: g.domain ?? null,
      tier: 'custom',
      status: effectiveProvenance(g),
      authType: g.authType,
      difficulty: rated ? g.difficulty : null,
      rated,
      partial: Boolean(g.partial || runState !== 'complete'),
      runState,
      pagesRead: g.pagesRead,
      claimsExtracted: g.claimsExtracted,
      useCaseKey: g.useCaseKey,
      updatedAt: g.updatedAt,
      ladderPreview: g.ladderPreview,
      handsOnPreview: g.handsOnPreview,
      waitPreview: g.waitPreview,
    });
  }

  const counts = {
    total: apps.length,
    rated: apps.filter((a) => a.status !== 'not_yet_investigated' && a.rated === true && a.runState === 'complete').length,
    partialOrUnrated: apps.filter(
      (a) =>
        a.status !== 'not_yet_investigated' &&
        a.runState !== 'failed' &&
        !(a.rated === true && a.runState === 'complete')
    ).length,
    failed: apps.filter((a) => a.status !== 'not_yet_investigated' && a.runState === 'failed').length,
    humanVerified: apps.filter((a) => a.status === 'human_verified').length,
    agentGenerated: apps.filter((a) => a.status === 'agent_generated').length,
    notYetInvestigated: apps.filter((a) => a.status === 'not_yet_investigated').length,
  };

  return { apps, counts };
}
