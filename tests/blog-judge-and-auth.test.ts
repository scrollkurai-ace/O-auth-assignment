import { afterEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const mockGenerateJson = vi.fn();

vi.mock('@/lib/pipeline/llm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/pipeline/llm')>();
  return {
    ...actual,
    isLlmConfigured: () => true,
    generateJson: (...args: unknown[]) => mockGenerateJson(...args),
  };
});

import { isBlogOrMarketingUrl, verifyClaims } from '@/lib/pipeline/verify';
import { isOfficialUrl } from '@/lib/pipeline/research';
import { classifyApp } from '@/lib/pipeline/classify';
import { defaultUnknownGates, emptyGateEvidence } from '@/lib/rubric';
import { DEFAULT_USE_CASE, READINESS_RUNG_META, makeUseCaseKey, type Guide } from '@/lib/schema';
import { GuideDetailView } from '@/components/GuideDetailView';

describe('Blog/marketing filter, stricter judge (WorkOS blog case), api_key_only proof & Not rated UI', () => {
  afterEach(() => {
    mockGenerateJson.mockReset();
  });

  it('classifies blog/marketing/generic-guide URLs as non-official while keeping developer docs official', () => {
    expect(isBlogOrMarketingUrl('https://workos.com/blog/oauth-authorization-code-grant')).toBe(true);
    expect(isBlogOrMarketingUrl('https://workos.com/guide/the-complete-guide-to-oauth')).toBe(true);
    expect(isBlogOrMarketingUrl('https://workos.com/pricing')).toBe(true);
    expect(isBlogOrMarketingUrl('https://workos.com/')).toBe(true);
    expect(isBlogOrMarketingUrl('https://workos.com/docs/authkit/connect/oauth')).toBe(false);
    expect(isBlogOrMarketingUrl('https://resend.com/docs/guides/building-a-resend-oauth-client.md')).toBe(false);
    expect(isBlogOrMarketingUrl('https://docs.example.com/')).toBe(false);

    expect(isOfficialUrl('https://workos.com/blog/oauth-authorization-code-grant', ['workos.com'])).toBe(false);
    expect(isOfficialUrl('https://workos.com/guide/the-complete-guide-to-oauth', ['workos.com'])).toBe(false);
    expect(isOfficialUrl('https://workos.com/docs/authkit/connect/oauth', ['workos.com'])).toBe(true);
  });

  it('WorkOS blog case: downgrades OFFICIAL to THIRD_PARTY and records judge rejection of generic OAuth education', async () => {
    const blogUrl = 'https://workos.com/blog/oauth-authorization-code-grant';
    const excerpt =
      "To initiate the flow, the application constructs a URL to the authorization server's /authorize endpoint, then opens it in the user's browser.";

    mockGenerateJson.mockResolvedValueOnce({
      data: {
        verdicts: [
          {
            id: 'ev-1',
            supported: false,
            note: 'Generic OAuth Authorization Code Grant education from a blog post, not a WorkOS-specific requirement.',
          },
        ],
      },
    });

    const result = await verifyClaims({
      pageTextMap: new Map([[blogUrl, excerpt]]),
      sourceTypeByUrl: new Map([[blogUrl, 'third_party']]),
      rawClaims: [
        {
          tag: 'OFFICIAL',
          claim: 'WorkOS uses /authorize to start user consent.',
          excerpt,
          sourceUrl: blogUrl,
          sourceTitle: 'WorkOS Blog',
        },
      ],
    });

    expect(mockGenerateJson).toHaveBeenCalledTimes(1);
    const judgeArgs = mockGenerateJson.mock.calls[0][0] as { systemInstruction: string };
    expect(judgeArgs.systemInstruction).toMatch(/generic OAuth/i);
    expect(judgeArgs.systemInstruction).toMatch(/marketing/i);

    expect(result.stats.judgeRejected).toBe(1);
    expect(result.stats.judgeDowngraded).toBe(1);
    expect(result.evidence[0].tag).toBe('INFERRED');
    expect(result.evidence[0].verification?.judgeSupported).toBe(false);
  });

  it('requires explicit API-key-only excerpt for api_key_only (never infers it from failing to find OAuth)', async () => {
    const docsUrl = 'https://clerk.com/docs';
    const genericText =
      'Clerk provides full-stack authentication and user management with products such as Organizations, Billing, and more. Clerk supports multiple authentication strategies so you can implement the strategy that makes sense for your users.';

    mockGenerateJson.mockResolvedValueOnce({
      data: {
        authType: 'api_key_only',
        supportsOAuth2: false,
        supportsOAuth1a: false,
        supportsApiKey: true,
        shortCircuit: true,
        reason: 'No OAuth docs found.',
        evidence: [
          {
            tag: 'OFFICIAL',
            claim: 'Clerk supports multiple authentication strategies.',
            excerpt: 'Clerk supports multiple authentication strategies so you can implement the strategy that makes sense for your users.',
            sourceUrl: docsUrl,
            sourceTitle: 'Clerk Docs',
            howToVerify: null,
          },
        ],
      },
    });

    const res = await classifyApp({
      resolved: {
        query: 'Clerk',
        canonicalName: 'Clerk',
        slug: 'clerk',
        officialDomains: ['clerk.com'],
        websiteUrl: 'https://clerk.com',
        developerPortalUrl: docsUrl,
        apiDocsUrls: [docsUrl],
        ambiguous: false,
        candidates: [],
        confidence: 'high',
        note: null,
      },
      safeFetch: async () => ({ ok: false, status: 404, finalUrl: docsUrl, contentType: '', text: '', bytesRead: 0, redirectChain: [] }),
      prefetchedSnippets: [{ url: docsUrl, title: 'Clerk Docs', text: genericText }],
    });

    expect(res.authType).toBe('unknown');
    expect(res.shortCircuit).toBe(false);
    expect(res.reason).toMatch(/failing to find OAuth is not proof of api_key_only/i);

    // Explicit API-key-only excerpt with no OAuth mentions is accepted
    const pmUrl = 'https://postmarkapp.com/developer/api/overview';
    const pmText =
      'Postmark uses an API key to authenticate requests via the X-Postmark-Server-Token header. Postmark does not support OAuth.';
    mockGenerateJson.mockResolvedValueOnce({
      data: {
        authType: 'api_key_only',
        supportsOAuth2: false,
        supportsOAuth1a: false,
        supportsApiKey: true,
        shortCircuit: true,
        reason: 'Uses server API key only.',
        evidence: [
          {
            tag: 'OFFICIAL',
            claim: 'Postmark uses an API key to authenticate requests and does not support OAuth.',
            excerpt: 'Postmark uses an API key to authenticate requests via the X-Postmark-Server-Token header. Postmark does not support OAuth.',
            sourceUrl: pmUrl,
            sourceTitle: 'Postmark Docs',
            howToVerify: null,
          },
        ],
      },
    });

    const okRes = await classifyApp({
      resolved: {
        query: 'Postmark',
        canonicalName: 'Postmark',
        slug: 'postmark',
        officialDomains: ['postmarkapp.com'],
        websiteUrl: 'https://postmarkapp.com',
        developerPortalUrl: pmUrl,
        apiDocsUrls: [pmUrl],
        ambiguous: false,
        candidates: [],
        confidence: 'high',
        note: null,
      },
      safeFetch: async () => ({ ok: false, status: 404, finalUrl: pmUrl, contentType: '', text: '', bytesRead: 0, redirectChain: [] }),
      prefetchedSnippets: [{ url: pmUrl, title: 'Postmark Docs', text: pmText }],
    });
    expect(okRes.authType).toBe('api_key_only');
    expect(okRes.shortCircuit).toBe(true);
  });

  it('Not rated GuideDetailView renders verified facts, what is missing, official links, and next step', () => {
    const now = '2026-12-23T04:00:00.000Z';
    const guide: Guide = {
      version: '1.0',
      slug: 'resend',
      appName: 'Resend',
      useCase: DEFAULT_USE_CASE,
      useCaseKey: makeUseCaseKey(DEFAULT_USE_CASE),
      provenance: 'agent_generated',
      reviewedBy: null,
      reviewedAt: null,
      generatedAt: now,
      verdictCard: {
        appName: 'Resend',
        slug: 'resend',
        canonicalUrl: 'https://resend.com',
        developerPortalUrl: 'https://resend.com/docs/introduction',
        authType: 'oauth2',
        shortCircuited: false,
        shortCircuitReason: null,
        runState: 'partial',
        rated: false,
        difficulty: null,
        score: null,
        triggeredGates: [],
        missingEvidence: ['Official evidence covering app registration / self-serve signup'],
        scoringRationale: ['Not rated'],
        gates: defaultUnknownGates(),
        gateEvidence: emptyGateEvidence('ev-1'),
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
          handsOnEffort: { min: null, max: null, unit: null, display: null, basis: 'Not rated', published: false, claimIds: [] },
          providerReviewWait: { min: null, max: null, unit: null, display: null, basis: 'Not rated', published: false, claimIds: [] },
          likelyCalendarTime: { min: null, max: null, unit: null, display: null, basis: 'Not rated', published: false, claimIds: [] },
        },
        costs: { summary: 'Unknown', tiers: [], claimIds: [] },
        biggestBlocker: 'Missing registration proof',
        nextAction: 'Check https://resend.com/docs/api-reference/oauth/register.md directly.',
        lastChecked: now,
        summary: 'Partial run',
        claimIds: ['ev-1'],
      },
      conceptClarification: {
        provider_oauth_app: 'App',
        integration: 'Int',
        user_connection: 'Conn',
        managed_oauth_app: 'Mgr',
      },
      managedAuthCheck: {
        provider: 'composio',
        status: 'available',
        docsUrl: 'https://docs.composio.dev/toolkits/managed-auth',
        toolkitSlug: 'resend',
        managedAuthNote: 'Available via API v3.1',
        pros: [],
        cons: [],
        tradeoffs: [],
        claimIds: [],
        checkedAt: now,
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
          pagesRead: 3,
          pagesBlocked: 0,
          claimsExtracted: 1,
          excerptsVerified: 1,
          excerptsFailed: 0,
          judgeSupported: 1,
          judgeDowngraded: 0,
          judgeRejected: 0,
          judgeSkipped: 0,
          dropped: 0,
          nonExcerptItems: 0,
          probesRun: 1,
          probeErrors: 0,
          durationMs: 12000,
          isStaticSnapshot: false,
          inputTokens: 100,
          outputTokens: 50,
          estimatedCostUsd: null,
          modelUsed: 'gemini-3.5-flash-lite',
          partial: true,
          partialReasons: ['Missing: Official evidence covering app registration / self-serve signup'],
        },
      },
      sources: [
        {
          url: 'https://resend.com/docs/api-reference/oauth/token.md',
          title: 'Resend OAuth Token API',
          type: 'official',
          retrievedAt: now,
          excerptCount: 1,
          blockedReason: null,
        },
      ],
      evidence: [
        {
          id: 'ev-1',
          tag: 'OFFICIAL',
          claim: 'Access tokens are JWTs valid for 900 seconds.',
          excerpt: 'Access tokens are JWTs signed with ES256, valid for 900 seconds.',
          sourceUrl: 'https://resend.com/docs/api-reference/oauth/token.md',
          sourceTitle: 'Resend OAuth Token API',
          retrievedAt: now,
          verification: { excerptMatched: true, judgeSupported: true },
          reasoning: null,
          howToVerify: null,
        },
      ],
    };

    const html = renderToStaticMarkup(
      React.createElement(GuideDetailView, { initialGuide: guide, source: 'db' })
    );
    expect(html).toContain('Not rated');
    expect(html).toContain('What failed or is missing');
    expect(html).toContain('Official evidence covering app registration');
    expect(html).toContain('Verified facts from official docs (1)');
    expect(html).toContain('Access tokens are JWTs valid for 900 seconds.');
    expect(html).toContain('Official links fetched (1)');
    expect(html).toContain('Resend OAuth Token API');
    expect(html).toContain('Next step');
  });
});
