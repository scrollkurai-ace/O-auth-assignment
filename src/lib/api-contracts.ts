/**
 * API Contracts (single source of truth for route handlers & UI clients)
 *
 * POST /api/generate
 *   Request body: GenerateRequestSchema ({ query, slug?, useCase?, refresh?, selectedCandidate? })
 *   Response:     text/event-stream (Server-Sent Events)
 *                 Each event is `data: <JSON SSEEvent>\n\n` matching SSEEventSchema.
 *   Stages:       resolve -> classify -> research -> verify -> probe -> synthesize -> publish
 *
 * GET /api/guides
 *   Response 200: GuidesListResponse
 *
 * GET /api/guides/[slug]?useCase=<useCaseKey>
 *   Response 200: { guide: Guide; source: 'db' | 'demo_seed' }
 *   Response 404: { error: string; slug: string; seed?: SeedApp }
 *
 * GET /api/health
 *   Response 200: { ok: boolean; dbReady: boolean; geminiConfigured: boolean; model: string; judgeModel: string }
 */

import type { Guide, GuideProvenance, SeedApp } from './schema';

export interface LadderPreviewDot {
  id: string;
  label: string;
  status: string | null;
}

export interface MergedAppEntry {
  slug: string;
  name: string;
  category: string;
  website: string;
  domain?: string | null;
  docsHint?: string;
  tier: 'demo' | 'library' | 'custom';
  status: GuideProvenance;
  authType?: string;
  difficulty?: string | null;
  rated?: boolean;
  partial?: boolean;
  runState?: 'complete' | 'partial' | 'failed';
  pagesRead?: number;
  claimsExtracted?: number;
  useCaseKey?: string;
  updatedAt?: string;
  shortNote?: string;
  ladderPreview?: LadderPreviewDot[];
  handsOnPreview?: string | null;
  waitPreview?: string | null;
}

export interface GuidesListResponse {
  apps: MergedAppEntry[];
  counts: {
    total: number;
    rated: number;
    partialOrUnrated: number;
    failed: number;
    humanVerified: number;
    agentGenerated: number;
    notYetInvestigated: number;
  };
}

export interface GuideGetResponse {
  guide: Guide;
  source: 'db' | 'demo_seed';
}

export interface HealthResponse {
  ok: boolean;
  supabase: string;
  supabaseTables?: Record<string, string>;
  gemini: string;
  groq: string;
  failoverTest?: {
    ok: boolean;
    triggered: boolean;
    provider?: 'gemini' | 'groq';
    model?: string;
    fallbackUsed?: boolean;
    searchGrounded?: boolean;
    latencyMs?: number;
    error?: string;
  };
  dbReady: boolean;
  geminiConfigured: boolean;
  groqConfigured: boolean;
  model: string;
  judgeModel: string;
  groqModel: string;
  searchGrounding: boolean;
  storageMode: 'supabase' | 'turso' | 'local_sqlite';
}
