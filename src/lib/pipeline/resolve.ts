import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  AmbiguityCandidateSchema,
  ResolveResultSchema,
  SeedAppSchema,
  slugifyApp,
  type AmbiguityCandidate,
  type ResolveResult,
  type SSEEvent,
  type SeedApp,
} from '@/lib/schema';

function loadSeedApps(): SeedApp[] {
  try {
    const seedPath = path.join(process.cwd(), 'data', 'seed-apps.json');
    if (!fs.existsSync(seedPath)) return [];
    const raw = JSON.parse(fs.readFileSync(seedPath, 'utf8'));
    if (!Array.isArray(raw)) return [];
    return raw
      .map((item) => SeedAppSchema.safeParse(item))
      .filter((r) => r.success)
      .map((r) => r.data);
  } catch {
    return [];
  }
}
import { safeUrl } from '@/lib/utils';
import { generateJson, isLlmConfigured, isSearchGroundingEnabled, type TokenUsageTracker } from './llm';

const LlmResolveResponseSchema = z.object({
  canonicalName: z.string().min(1),
  slug: z.string().optional(),
  officialDomains: z.array(z.string()).default([]),
  websiteUrl: z.string().nullable().default(null),
  developerPortalUrl: z.string().nullable().default(null),
  apiDocsUrls: z.array(z.string()).default([]),
  ambiguous: z.boolean().default(false),
  candidates: z.array(AmbiguityCandidateSchema).default([]),
  confidence: z.enum(['high', 'medium', 'low']).default('medium'),
  note: z.string().nullable().default(null),
});

function normalizeDomain(input: string): string | null {
  try {
    const withScheme = input.includes('://') ? input : `https://${input}`;
    const parsed = new URL(withScheme);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
    if (!host || !host.includes('.') || host === 'localhost') return null;
    return host;
  } catch {
    return null;
  }
}

function looksLikeUrlOrDomain(query: string): boolean {
  const trimmed = query.trim();
  if (trimmed.includes(' ')) return false;
  if (/^https?:\/\//i.test(trimmed)) return true;
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/.*)?$/i.test(trimmed);
}

function matchSeedApp(query: string, slugHint: string | undefined, seeds: SeedApp[]): SeedApp | null {
  const qLower = query.trim().toLowerCase();
  const slugLower = slugHint?.trim().toLowerCase();

  if (slugLower) {
    const bySlug = seeds.find((s) => s.slug.toLowerCase() === slugLower);
    if (bySlug) return bySlug;
  }

  const exactSlug = seeds.find((s) => s.slug.toLowerCase() === slugifyApp(query));
  if (exactSlug) return exactSlug;

  const exactName = seeds.find((s) => s.name.toLowerCase() === qLower);
  if (exactName) return exactName;

  if (looksLikeUrlOrDomain(query)) {
    const inputDomain = normalizeDomain(query);
    if (inputDomain) {
      const byDomain = seeds.find((s) => {
        const seedDomain = normalizeDomain(s.website);
        return seedDomain && (inputDomain === seedDomain || inputDomain.endsWith(`.${seedDomain}`));
      });
      if (byDomain) return byDomain;
    }
  }

  return null;
}

const MULTI_TENANT_DOC_HOSTS = new Set([
  'learn.microsoft.com',
  'docs.microsoft.com',
  'developers.facebook.com',
  'developers.google.com',
]);

function buildSeedResolveResult(query: string, seed: SeedApp): ResolveResult {
  const websiteDomain = normalizeDomain(seed.website);
  const rawDocsDomain = seed.docsHint ? normalizeDomain(seed.docsHint) : null;
  const docsDomain = rawDocsDomain && !MULTI_TENANT_DOC_HOSTS.has(rawDocsDomain) ? rawDocsDomain : null;
  const officialDomains = Array.from(
    new Set([websiteDomain, docsDomain].filter((d): d is string => Boolean(d)))
  );
  const safeWebsite = safeUrl(seed.website);
  const safeDocs = safeUrl(seed.docsHint);
  return ResolveResultSchema.parse({
    query,
    canonicalName: seed.name,
    slug: seed.slug,
    officialDomains,
    websiteUrl: safeWebsite,
    developerPortalUrl: safeDocs,
    apiDocsUrls: safeDocs ? [safeDocs] : [],
    ambiguous: false,
    candidates: [],
    confidence: 'high',
    note: `Matched curated directory entry "${seed.name}" (${seed.category}).`,
  });
}

function buildCandidateResolveResult(query: string, candidate: AmbiguityCandidate): ResolveResult {
  const domain = normalizeDomain(candidate.officialDomain);
  const safeDocs = safeUrl(candidate.apiDocsUrl);
  const rawDocsDomain = safeDocs ? normalizeDomain(safeDocs) : null;
  const docsDomain = rawDocsDomain && !MULTI_TENANT_DOC_HOSTS.has(rawDocsDomain) ? rawDocsDomain : null;
  const officialDomains = Array.from(
    new Set([domain, docsDomain].filter((d): d is string => Boolean(d)))
  );
  return ResolveResultSchema.parse({
    query,
    canonicalName: candidate.name,
    slug: slugifyApp(candidate.slug || candidate.name),
    officialDomains,
    websiteUrl: domain ? `https://${domain}` : null,
    developerPortalUrl: safeDocs,
    apiDocsUrls: safeDocs ? [safeDocs] : [],
    ambiguous: false,
    candidates: [],
    confidence: 'high',
    note: `Resolved using user-selected candidate "${candidate.name}" (${candidate.officialDomain}).`,
  });
}

function buildUrlFallbackResolve(query: string, slugHint?: string): ResolveResult | null {
  if (!looksLikeUrlOrDomain(query)) return null;
  const withScheme = query.trim().includes('://') ? query.trim() : `https://${query.trim()}`;
  const valid = safeUrl(withScheme);
  if (!valid) return null;
  const domain = normalizeDomain(valid);
  if (!domain) return null;
  const baseName = domain.split('.')[0];
  const canonicalName = baseName.charAt(0).toUpperCase() + baseName.slice(1);
  const slug = slugifyApp(slugHint || domain);
  return ResolveResultSchema.parse({
    query,
    canonicalName,
    slug,
    officialDomains: [domain],
    websiteUrl: valid,
    developerPortalUrl: null,
    apiDocsUrls: [],
    ambiguous: false,
    candidates: [],
    confidence: 'medium',
    note: `Normalized URL input to domain ${domain}.`,
  });
}

const KNOWN_AMBIGUOUS_BARE_NAMES = new Set([
  'mercury',
  'apollo',
  'atlas',
  'aurora',
  'prism',
  'spark',
  'orbit',
  'pulse',
  'nova',
  'nexus',
  'tempo',
  'vertex',
  'beacon',
  'compass',
  'harbor',
]);

export interface ResolveParams {
  query: string;
  slug?: string;
  selectedCandidate?: AmbiguityCandidate;
  tracker?: TokenUsageTracker;
  signal?: AbortSignal;
  emit?: (event: SSEEvent) => void;
}

export async function resolveApp(params: ResolveParams): Promise<ResolveResult> {
  const query = params.query.trim();

  if (params.selectedCandidate) {
    return buildCandidateResolveResult(query, params.selectedCandidate);
  }

  const seeds = loadSeedApps();
  const isBareAmbiguous =
    !params.slug &&
    !looksLikeUrlOrDomain(query) &&
    KNOWN_AMBIGUOUS_BARE_NAMES.has(query.toLowerCase());

  if (!isBareAmbiguous) {
    const seedMatch = matchSeedApp(query, params.slug, seeds);
    if (seedMatch) {
      return buildSeedResolveResult(query, seedMatch);
    }
  }

  const urlFallback = buildUrlFallbackResolve(query, params.slug);

  if (!isLlmConfigured()) {
    if (urlFallback) {
      return {
        ...urlFallback,
        note: `${urlFallback.note} (GEMINI_API_KEY not configured; resolved via URL normalization only.)`,
      };
    }
    const fallbackSeed = matchSeedApp(query, params.slug, seeds);
    if (fallbackSeed) {
      return buildSeedResolveResult(query, fallbackSeed);
    }
    const slug = slugifyApp(params.slug || query);
    return ResolveResultSchema.parse({
      query,
      canonicalName: query,
      slug,
      officialDomains: [],
      websiteUrl: null,
      developerPortalUrl: null,
      apiDocsUrls: [],
      ambiguous: false,
      candidates: [],
      confidence: 'low',
      note: 'GEMINI_API_KEY not configured; could not resolve official domains or developer docs URLs.',
    });
  }

  try {
    params.emit?.({
      type: 'stage_progress',
      stage: 'resolve',
      message: `Resolving "${query}" to canonical product & official documentation...`,
      timestamp: new Date().toISOString(),
    });

    const seedHintText = (() => {
      const s = matchSeedApp(query, params.slug, seeds);
      return s
        ? `Directory note: "${s.name}" (${s.website}${s.docsHint ? `, docs: ${s.docsHint}` : ''}) exists in our catalog.`
        : 'No exact curated seed match.';
    })();

    const llmRes = await generateJson({
      prompt: [
        `Resolve the following SaaS/API app query into a canonical product identity and official developer documentation URLs.`,
        `Query: "${query}"`,
        seedHintText,
        `Rules:`,
        `1. Only return real, verified official domains and documentation URLs (never invent paths you are not confident exist).`,
        `2. If the bare query is genuinely ambiguous across 2+ distinct well-known software products with APIs (for example "Mercury" could be Mercury banking mercury.com vs Mercury APIs, "Apollo" could be Apollo.io sales vs Apollo GraphQL), set ambiguous=true and return 2-4 concrete candidates with distinct officialDomain values.`,
        `3. Do NOT mark unambiguous well-known apps (like Slack, GitHub, Gmail, Linear, Stripe, Notion, Postmark) ambiguous.`,
        `4. Output JSON matching this shape:`,
        `{`,
        `  "canonicalName": string,`,
        `  "slug": string,`,
        `  "officialDomains": string[],`,
        `  "websiteUrl": string | null,`,
        `  "developerPortalUrl": string | null,`,
        `  "apiDocsUrls": string[],`,
        `  "ambiguous": boolean,`,
        `  "candidates": [{ "name": string, "slug": string, "officialDomain": string, "description": string, "apiDocsUrl": string | null }],`,
        `  "confidence": "high" | "medium" | "low",`,
        `  "note": string | null`,
        `}`,
      ].join('\n'),
      useSearchGrounding: isSearchGroundingEnabled(),
      schema: LlmResolveResponseSchema,
      timeoutMs: 15_000,
      temperature: 0,
      tracker: params.tracker,
      signal: params.signal,
    });

    const data = llmRes.data;
    const cleanDomains = Array.from(
      new Set(
        data.officialDomains
          .map((d) => normalizeDomain(d))
          .filter((d): d is string => Boolean(d))
      )
    );
    const websiteUrl = safeUrl(data.websiteUrl);
    if (websiteUrl) {
      const wd = normalizeDomain(websiteUrl);
      if (wd && !cleanDomains.includes(wd)) cleanDomains.unshift(wd);
    }
    const developerPortalUrl = safeUrl(data.developerPortalUrl);
    const apiDocsUrls = Array.from(
      new Set(data.apiDocsUrls.map((u) => safeUrl(u)).filter((u): u is string => Boolean(u)))
    ).slice(0, 6);

    const candidates = data.candidates
      .map((c) => ({
        ...c,
        slug: slugifyApp(c.slug || c.name),
        officialDomain: normalizeDomain(c.officialDomain) ?? c.officialDomain.trim(),
        apiDocsUrl: safeUrl(c.apiDocsUrl),
      }))
      .slice(0, 5);

    return ResolveResultSchema.parse({
      query,
      canonicalName: data.canonicalName.trim(),
      slug: slugifyApp(params.slug || data.slug || data.canonicalName),
      officialDomains: cleanDomains,
      websiteUrl,
      developerPortalUrl,
      apiDocsUrls,
      ambiguous: data.ambiguous && candidates.length >= 2,
      candidates: data.ambiguous && candidates.length >= 2 ? candidates : [],
      confidence: data.confidence,
      note: data.note,
    });
  } catch (err) {
    const fallbackSeed = matchSeedApp(query, params.slug, seeds);
    if (fallbackSeed) return buildSeedResolveResult(query, fallbackSeed);
    if (urlFallback) {
      return {
        ...urlFallback,
        note: `${urlFallback.note} (LLM resolve fallback: ${err instanceof Error ? err.message.slice(0, 120) : 'error'})`,
      };
    }
    return ResolveResultSchema.parse({
      query,
      canonicalName: query,
      slug: slugifyApp(params.slug || query),
      officialDomains: [],
      websiteUrl: null,
      developerPortalUrl: null,
      apiDocsUrls: [],
      ambiguous: false,
      candidates: [],
      confidence: 'low',
      note: `Resolution degraded: ${err instanceof Error ? err.message.slice(0, 140) : 'unknown error'}`,
    });
  }
}
