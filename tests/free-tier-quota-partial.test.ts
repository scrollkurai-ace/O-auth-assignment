import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const mockGenerateJson = vi.fn();

vi.mock('server-only', () => ({}));
vi.mock('@/lib/pipeline/llm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/pipeline/llm')>();
  return {
    ...actual,
    isLlmConfigured: () => true,
    generateJson: (...args: unknown[]) => mockGenerateJson(...args),
  };
});

import { isDailyQuotaError, withTransientRetry } from '@/lib/llm-core';
import { TokenUsageTracker } from '@/lib/pipeline/llm';
import { verifyClaims } from '@/lib/pipeline/verify';
import { synthesizeGuide } from '@/lib/pipeline/synthesize';
import { runPipeline } from '@/lib/pipeline/orchestrator';
import { shouldOverwriteGuide } from '@/lib/db';
import {
  buildGuideMetadata,
  defaultFalseGates,
  getRatingDisplayLabel,
  isExcerptMatchedNotJudged,
  isGuideRated,
} from '@/lib/rubric';
import { guideToMarkdown } from '@/lib/markdown';
import {
  DEFAULT_USE_CASE,
  READINESS_RUNG_META,
  type EvidenceItem,
  type Guide,
  type SSEEvent,
} from '@/lib/schema';
import { GuideDetailView } from '@/components/GuideDetailView';
import type { ComposioCheckResult, OAuthProbeOutput } from '@/lib/interfaces';

const NOW = '2026-12-23T06:15:00.000Z';

function makeProbeOutput(): OAuthProbeOutput {
  return {
    probes: [
      {
        probeType: 'well_known_oauth',
        method: 'GET',
        url: 'https://signin.workos.com/.well-known/oauth-authorization-server',
        requestSummary: 'GET /.well-known/oauth-authorization-server',
        statusCode: 200,
        responseSummary: 'HTTP 200 RFC 8414 metadata found',
        testedAt: NOW,
        ok: true,
      },
    ],
    evidence: [
      {
        id: 'probe-1',
        tag: 'TESTED',
        claim: 'OAuth 2.0 discovery metadata responded HTTP 200.',
        excerpt: '{"authorization_endpoint":"https://signin.workos.com/oauth2/authorize"}',
        sourceUrl: 'https://signin.workos.com/.well-known/oauth-authorization-server',
        sourceTitle: 'RFC 8414 Probe',
        retrievedAt: NOW,
        reasoning: null,
        howToVerify: null,
      },
    ],
    supportsPkce: true,
    supportsDcr: null,
    authorizationEndpoint: 'https://signin.workos.com/oauth2/authorize',
    tokenEndpoint: 'https://signin.workos.com/oauth2/token',
    issuer: 'https://signin.workos.com',
    portalWallDetected: null,
    portalWallNote: null,
  };
}

function makeComposio(): ComposioCheckResult {
  return {
    check: {
      provider: 'composio',
      status: 'not_available',
      docsUrl: 'https://docs.composio.dev/toolkits/managed-auth',
      toolkitSlug: null,
      managedAuthNote: 'Empty composio_managed_auth_schemes.',
      pros: [],
      cons: [],
      tradeoffs: [],
      claimIds: [],
      checkedAt: NOW,
    },
    evidence: [],
    probe: {
      probeType: 'composio_docs',
      method: 'GET',
      url: 'https://backend.composio.dev/api/v3.1/toolkits/workos',
      requestSummary: 'GET Composio toolkit API',
      statusCode: 200,
      responseSummary: 'Empty schemes',
      testedAt: NOW,
      ok: true,
    },
  };
}

function makeOfficialEv(id: string, excerptMatched = true, judgeSupported?: boolean): EvidenceItem {
  return {
    id,
    tag: 'OFFICIAL',
    claim: `Official claim ${id} covering OAuth 2.0 redirect URIs.`,
    excerpt: `Official excerpt ${id}: OAuth 2.0 authorization code flow requires redirect_uri.`,
    sourceUrl: 'https://workos.com/docs/authkit/connect/oauth',
    sourceTitle: 'WorkOS Docs',
    retrievedAt: NOW,
    verification: {
      excerptMatched,
      ...(typeof judgeSupported === 'boolean' ? { judgeSupported } : {}),
    },
    reasoning: null,
    howToVerify: null,
  };
}

describe('Free-tier 429 partial guide, judge batching, Retry-After, overwrite guard & unjudged labels', () => {
  afterEach(() => {
    mockGenerateJson.mockReset();
    vi.restoreAllMocks();
  });

  it('builds a code-only partial guide with ZERO further LLM calls on 429 after >= 1 OFFICIAL claim is verified', async () => {
    const ev1 = makeOfficialEv('ev-1', true, undefined);
    const guide = await synthesizeGuide({
      resolved: {
        query: 'WorkOS',
        canonicalName: 'WorkOS',
        slug: 'workos',
        officialDomains: ['workos.com'],
        websiteUrl: 'https://workos.com',
        developerPortalUrl: 'https://dashboard.workos.com',
        apiDocsUrls: ['https://workos.com/docs/authkit/connect/oauth'],
        ambiguous: false,
        candidates: [],
        confidence: 'high',
        note: null,
      },
      classification: {
        authType: 'oauth2',
        supportsOAuth2: true,
        supportsOAuth1a: false,
        supportsApiKey: false,
        shortCircuit: false,
        reason: 'Live probe confirmed OAuth 2.0 endpoints.',
        evidence: [],
      },
      useCase: DEFAULT_USE_CASE,
      research: {
        pages: [
          {
            url: 'https://workos.com/docs/authkit/connect/oauth',
            finalUrl: 'https://workos.com/docs/authkit/connect/oauth',
            title: 'WorkOS OAuth Docs',
            sourceType: 'official',
            normalizedText: ev1.excerpt ?? '',
            retrievedAt: NOW,
            ok: true,
            statusCode: 200,
            bytesRead: 4000,
            blockedReason: null,
          },
        ],
        blockedPages: [],
        rawClaims: [],
        pageTextMap: new Map(),
        pagesRead: 1,
        pagesBlocked: 0,
        discoveredDeveloperPortalUrl: 'https://dashboard.workos.com',
        searchQueriesUsed: [],
        quotaHit: true,
        errors: ['Groq HTTP 429: rate limit'],
      },
      verified: {
        evidence: [ev1],
        conflicts: [],
        stats: {
          claimsExtracted: 1,
          excerptsVerified: 1,
          excerptsFailed: 0,
          nonExcerptItems: 0,
          judgeSupported: 0,
          judgeDowngraded: 0,
          judgeRejected: 0,
          judgeSkipped: 1,
          dropped: 0,
        },
        quotaHit: true,
      },
      probeOutput: makeProbeOutput(),
      composioResult: makeComposio(),
      tracker: new TokenUsageTracker(),
      durationMs: 4200,
      partialReasons: ['Groq HTTP 429: rate limit'],
    });

    // Zero LLM calls inside synthesizeGuide!
    expect(mockGenerateJson).not.toHaveBeenCalled();
    expect(guide.verdictCard.runState).toBe('partial');
    expect(guide.verdictCard.rated).toBe(false);
    expect(guide.verdictCard.difficulty).toBeNull();
    expect(isGuideRated(guide)).toBe(false);
    expect(getRatingDisplayLabel(guide)).toBe('Not rated (quota limit reached)');
    expect(buildGuideMetadata(guide, 'workos').title).toBe(
      'WorkOS: Not rated (quota limit reached) (oauth2)'
    );
    expect(guide.verdictCard.nextAction).toMatch(/Retry/i);
    expect(isExcerptMatchedNotJudged(ev1)).toBe(true);

    // Check UI and Markdown labels
    const html = renderToStaticMarkup(
      React.createElement(GuideDetailView, { initialGuide: guide, source: 'db' })
    );
    expect(html).toContain('Not rated (quota limit reached)');
    expect(html).toContain('excerpt matched, not judged');
    expect(html).toContain('Retry Live');

    const md = guideToMarkdown(guide);
    expect(md).toContain('**Not rated (quota limit reached)**');
    expect(md).toContain('excerpt matched, not judged');
  });

  it('never lets a partial guide overwrite a rated guide or a more complete partial guide', () => {
    const basePartial = (slug: string, officialCount: number, pagesRead: number): Guide => {
      const evs = Array.from({ length: officialCount }, (_, i) =>
        makeOfficialEv(`ev-${i + 1}`, true, undefined)
      );
      return {
        version: '1.0',
        slug,
        appName: 'WorkOS',
        useCase: DEFAULT_USE_CASE,
        useCaseKey: 'public__narrow__server_side__ai_agent',
        provenance: 'agent_generated',
        reviewedBy: null,
        reviewedAt: null,
        generatedAt: NOW,
        verdictCard: {
          appName: 'WorkOS',
          slug,
          canonicalUrl: 'https://workos.com',
          developerPortalUrl: 'https://dashboard.workos.com',
          authType: 'oauth2',
          shortCircuited: false,
          shortCircuitReason: null,
          runState: 'partial',
          rated: false,
          difficulty: null,
          score: null,
          missingEvidence: ['Quota limit reached'],
          triggeredGates: [],
          scoringRationale: ['Not rated (quota limit reached)'],
          gates: { ...defaultFalseGates(), self_serve_signup: null },
          gateEvidence: {
            self_serve_signup: { value: null, status: 'unknown', claimIds: [] },
            domain_or_business_verification: { value: null, status: 'unknown', claimIds: [] },
            manual_review: { value: null, status: 'unknown', claimIds: [] },
            demo_video: { value: null, status: 'unknown', claimIds: [] },
            security_assessment: { value: null, status: 'unknown', claimIds: [] },
            partner_or_contract_gate: { value: null, status: 'unknown', claimIds: [] },
            paid_account_required: { value: null, status: 'unknown', claimIds: [] },
            enterprise_admin_consent: { value: null, status: 'unknown', claimIds: [] },
            no_public_access: { value: null, status: 'unknown', claimIds: [] },
          },
          ladder: (['L1_TEST', 'L2_PILOT', 'L3_PRODUCTION', 'L4_SCALE'] as const).map((id) => ({
            id,
            title: READINESS_RUNG_META[id].title,
            definition: READINESS_RUNG_META[id].definition,
            status: null,
            difficulty: null,
            summary: 'Not rated',
            blockers: [],
            prerequisites: [],
            claimIds: [],
          })),
          timeModel: {
            handsOnEffort: { min: null, max: null, unit: null, display: null, basis: 'Not published', published: false, claimIds: [] },
            providerReviewWait: { min: null, max: null, unit: null, display: null, basis: 'Not published', published: false, claimIds: [] },
            likelyCalendarTime: { min: null, max: null, unit: null, display: null, basis: 'Not published', published: false, claimIds: [] },
          },
          costs: { summary: 'Unknown', tiers: [], claimIds: [] },
          biggestBlocker: 'Not rated (quota limit reached)',
          nextAction: 'Retry Live',
          lastChecked: NOW,
          summary: 'Partial',
          claimIds: [],
        },
        conceptClarification: {
          provider_oauth_app: 'App',
          integration: 'Int',
          user_connection: 'Conn',
          managed_oauth_app: 'Mgr',
        },
        managedAuthCheck: {
          provider: 'composio',
          status: 'unknown',
          docsUrl: 'https://docs.composio.dev/toolkits/managed-auth',
          toolkitSlug: null,
          managedAuthNote: 'Unknown',
          pros: [],
          cons: [],
          tradeoffs: [],
          claimIds: [],
          checkedAt: NOW,
        },
        prerequisites: [],
        steps: [],
        drafts: [],
        gotchas: [],
        verificationLedger: {
          testedItems: [],
          notTestedItems: [],
          openQuestions: [],
          conflicts: [],
          uncitedFlags: [],
          stats: {
            pagesRead,
            pagesBlocked: 0,
            claimsExtracted: officialCount,
            excerptsVerified: officialCount,
            excerptsFailed: 0,
            judgeSupported: 0,
            judgeDowngraded: 0,
            judgeRejected: 0,
            judgeSkipped: officialCount,
            dropped: 0,
            nonExcerptItems: 0,
            probesRun: 1,
            probeErrors: 0,
            durationMs: 1000,
            isStaticSnapshot: false,
            inputTokens: 0,
            outputTokens: 0,
            estimatedCostUsd: null,
            modelUsed: null,
            partial: true,
            partialReasons: ['Not rated (quota limit reached)'],
          },
        },
        sources: [],
        evidence: evs,
      };
    };

    const existing6 = basePartial('workos', 6, 6);
    const incoming2 = basePartial('workos', 2, 2);
    const incoming7 = basePartial('workos', 7, 6);
    const existingRated: Guide = {
      ...basePartial('workos', 4, 4),
      verdictCard: {
        ...basePartial('workos', 4, 4).verdictCard,
        rated: true,
        difficulty: 'Moderate',
        runState: 'complete',
      },
      verificationLedger: {
        ...basePartial('workos', 4, 4).verificationLedger,
        stats: {
          ...basePartial('workos', 4, 4).verificationLedger.stats,
          partial: false,
        },
      },
    };

    expect(shouldOverwriteGuide(existingRated, incoming7)).toBe(false);
    expect(shouldOverwriteGuide(existing6, incoming2)).toBe(false);
    expect(shouldOverwriteGuide(existing6, incoming7)).toBe(true);
  });

  it('respects Retry-After only when it fits within remainingBudgetMs and bails immediately on daily quota errors', async () => {
    const slept: number[] = [];
    let tries = 0;
    const okRes = await withTransientRetry(
      async () => {
        tries += 1;
        if (tries === 1) {
          const e = new Error('Groq HTTP 429') as Error & { status?: number; retryAfterMs?: number };
          e.status = 429;
          e.retryAfterMs = 1_500;
          throw e;
        }
        return 'ok';
      },
      {
        maxRetries: 2,
        maxDelayMs: 6_000,
        remainingBudgetMs: 10_000,
        sleep: async (ms) => {
          slept.push(ms);
        },
      }
    );
    expect(okRes).toBe('ok');
    expect(slept).toEqual([1_500]);

    // Too-long Retry-After must NOT sleep or retry
    const sleptLong: number[] = [];
    let longTries = 0;
    await expect(
      withTransientRetry(
        async () => {
          longTries += 1;
          const e = new Error('Groq HTTP 429') as Error & { status?: number; retryAfterMs?: number };
          e.status = 429;
          e.retryAfterMs = 60_000;
          throw e;
        },
        {
          maxRetries: 2,
          maxDelayMs: 6_000,
          remainingBudgetMs: 10_000,
          sleep: async (ms) => {
            sleptLong.push(ms);
          },
        }
      )
    ).rejects.toThrow(/429/);
    expect(longTries).toBe(1);
    expect(sleptLong).toEqual([]);

    // Gemini daily quota error detected and never retried
    const dailyErr = new Error(
      'Gemini HTTP 429: GenerateRequestsPerDayPerProjectPerModel-FreeTier "retryDelay":"6360s"'
    );
    expect(isDailyQuotaError(dailyErr)).toBe(true);
    let dailyTries = 0;
    await expect(
      withTransientRetry(
        async () => {
          dailyTries += 1;
          throw dailyErr;
        },
        { maxRetries: 2, sleep: async () => undefined }
      )
    ).rejects.toThrow(/GenerateRequestsPerDay/);
    expect(dailyTries).toBe(1);
  });

  it('batches 20 verified excerpts into ONE single judge call and flags quotaHit + unjudged labels on 429', async () => {
    const pageUrl = 'https://workos.com/docs/authkit/connect/oauth';
    const rawClaims = Array.from({ length: 20 }, (_, i) => ({
      tag: 'OFFICIAL' as const,
      claim: `WorkOS rule ${i + 1} applies to OAuth apps.`,
      excerpt: `WorkOS documentation line ${i + 1} defines OAuth app behavior.`,
      sourceUrl: pageUrl,
      sourceTitle: 'WorkOS Docs',
    }));
    const pageText = rawClaims.map((c) => c.excerpt).join('\n');

    mockGenerateJson.mockRejectedValueOnce(new Error('Groq HTTP 429: rate limit'));

    const res = await verifyClaims({
      rawClaims,
      pageTextMap: new Map([[pageUrl, pageText]]),
      sourceTypeByUrl: new Map([[pageUrl, 'official']]),
    });

    // All 20 claims went into 1 single batched LLM judge call (not 2!)
    expect(mockGenerateJson).toHaveBeenCalledTimes(1);
    expect(res.quotaHit).toBe(true);
    expect(res.stats.excerptsVerified).toBe(20);
    expect(res.stats.judgeSkipped).toBe(20);
    expect(res.evidence.every((e) => isExcerptMatchedNotJudged(e))).toBe(true);
    expect(res.evidence[0].verification?.judgeNote).toContain('excerpt matched, not judged');
  });

  it('runPipeline saves the partial quota-limited guide when >= 1 OFFICIAL claim was verified so user gets a shareable link', async () => {
    const events: SSEEvent[] = [];
    const saveGuide = vi.fn(async () => undefined);
    const pageUrl = 'https://workos.com/docs/authkit/connect/oauth';
    const excerpt = 'WorkOS Connect supports OAuth 2.0 authorization code flow with redirect URIs.';

    // 1. resolve -> deterministic URL
    mockGenerateJson.mockResolvedValueOnce({
      data: {
        canonicalName: 'WorkOS',
        slug: 'workos',
        officialDomains: ['workos.com'],
        websiteUrl: 'https://workos.com',
        developerPortalUrl: 'https://dashboard.workos.com',
        apiDocsUrls: [pageUrl],
        ambiguous: false,
        candidates: [],
        confidence: 'high',
        note: null,
      },
    });
    // 2. classify
    mockGenerateJson.mockResolvedValueOnce({
      data: {
        authType: 'oauth2',
        supportsOAuth2: true,
        supportsOAuth1a: false,
        supportsApiKey: false,
        shortCircuit: false,
        reason: 'OAuth 2.0 documented',
        evidence: [],
      },
    });
    // 3. extract -> returns 1 valid official claim
    mockGenerateJson.mockResolvedValueOnce({
      data: {
        discoveredDeveloperPortalUrl: 'https://dashboard.workos.com',
        claims: [
          {
            tag: 'OFFICIAL',
            claim: 'WorkOS Connect supports OAuth 2.0 authorization code flow with redirect URIs.',
            excerpt,
            sourceUrl: pageUrl,
            sourceTitle: 'WorkOS Docs',
            reasoning: null,
            howToVerify: null,
          },
        ],
      },
    });
    // 4. judge -> hits 429!
    mockGenerateJson.mockRejectedValueOnce(new Error('Groq HTTP 429: rate limit'));

    const out = await runPipeline({
      query: 'WorkOS',
      slug: 'workos',
      useCase: DEFAULT_USE_CASE,
      refresh: true,
      emit: (e) => events.push(e),
      deps: {
        safeFetch: async (url) => ({
          ok: true,
          status: 200,
          finalUrl: url,
          contentType: 'text/html',
          text: `<html><title>WorkOS Docs</title><body><p>${excerpt} Additional documentation text for length threshold.</p></body></html>`,
          bytesRead: 300,
          redirectChain: [],
        }),
        probeOAuth: async () => makeProbeOutput(),
        checkComposio: async () => makeComposio(),
        saveGuide,
        recordGuideRun: vi.fn(async () => undefined),
      },
    });

    // Stopped immediately after the 429 judge call (NO synthesis or gate-judge calls!)
    expect(mockGenerateJson).toHaveBeenCalledTimes(4);
    expect(saveGuide).toHaveBeenCalledTimes(1);
    expect(out?.verdictCard.runState).toBe('partial');
    expect(out?.verdictCard.rated).toBe(false);
    expect(getRatingDisplayLabel(out!)).toBe('Not rated (quota limit reached)');
    const doneEvt = events.find((e) => e.type === 'done');
    expect(doneEvt?.type).toBe('done');
    if (doneEvt?.type === 'done') {
      expect(doneEvt.slug).toBe('workos');
    }
  });
});
