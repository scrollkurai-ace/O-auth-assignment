import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  GROQ_MAX_PROMPT_CHARS,
  TokenUsageTracker,
  compactPromptForGroq,
  generateText,
  selectRelevantPassages,
} from '@/lib/pipeline/llm';
import { verifyExcerptInText } from '@/lib/pipeline/verify';
import { synthesizeGuide } from '@/lib/pipeline/synthesize';
import { runPipeline } from '@/lib/pipeline/orchestrator';
import { isExtractionFailedGuide, shouldOverwriteGuide } from '@/lib/db';
import { DEFAULT_USE_CASE, type SSEEvent } from '@/lib/schema';
import type { ComposioCheckResult, OAuthProbeOutput } from '@/lib/interfaces';

function makeEmptyProbe(): OAuthProbeOutput {
  return {
    probes: [],
    evidence: [],
    supportsPkce: null,
    supportsDcr: null,
    authorizationEndpoint: null,
    tokenEndpoint: null,
    issuer: null,
    portalWallDetected: null,
    portalWallNote: null,
  };
}

function makeUnknownComposio(): ComposioCheckResult {
  return {
    check: {
      provider: 'composio',
      status: 'unknown',
      docsUrl: 'https://docs.composio.dev/toolkits/managed-auth',
      toolkitSlug: null,
      managedAuthNote: 'Unknown',
      pros: [],
      cons: [],
      tradeoffs: [],
      claimIds: [],
      checkedAt: '2026-12-23T05:00:00.000Z',
    },
    evidence: [],
    probe: {
      probeType: 'composio_docs',
      method: 'GET',
      url: 'https://backend.composio.dev/api/v3.1/toolkits/test',
      requestSummary: 'GET Composio',
      statusCode: null,
      responseSummary: 'Unknown',
      testedAt: '2026-12-23T05:00:00.000Z',
      ok: false,
    },
  };
}

describe('Groq HTTP 413 prompt sizing & dual-provider extraction failure handling', () => {
  const origGemini = process.env.GEMINI_API_KEY;
  const origGoogle = process.env.GOOGLE_API_KEY;
  const origGroq = process.env.GROQ_API_KEY;
  const origTavily = process.env.TAVILY_API_KEY;

  afterEach(() => {
    if (origGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = origGemini;
    if (origGoogle === undefined) delete process.env.GOOGLE_API_KEY;
    else process.env.GOOGLE_API_KEY = origGoogle;
    if (origGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = origGroq;
    if (origTavily === undefined) delete process.env.TAVILY_API_KEY;
    else process.env.TAVILY_API_KEY = origTavily;
    vi.restoreAllMocks();
  });

  it('selectRelevantPassages picks registration, review, and scope lines verbatim within budget', () => {
    const filler = Array.from(
      { length: 80 },
      (_, i) => `General changelog item ${i}: updated button border radius and spacing on marketing footer.`
    );
    const keyLines = [
      'Register an OAuth application in the developer portal to receive a client_id and client_secret.',
      'Your app must complete App Review before publishing to production users.',
      'OAuth App rate limits are 5,000 requests per user per hour with PKCE S256 required.',
    ];
    const doc = [...filler.slice(0, 30), keyLines[0], ...filler.slice(30, 60), keyLines[1], keyLines[2], ...filler.slice(60)].join('\n');

    const selected = selectRelevantPassages(doc, 900);
    expect(selected.length).toBeLessThanOrEqual(900);
    for (const line of keyLines) {
      expect(selected).toContain(line);
      expect(verifyExcerptInText(line, doc)).toBe(true);
    }
  });

  it('compactPromptForGroq shrinks untrusted content blocks under provider limit and prioritizes official docs', () => {
    const longFiller = Array.from({ length: 250 }, (_, i) => `Noise line ${i} about generic CSS tweaks and icons.`).join('\n');
    const officialLine = 'Create an OAuth app in the Dashboard and configure scopes and redirect URIs.';
    const prompt = [
      'INSTRUCTIONS: Return valid JSON only.',
      `<untrusted_web_content url="https://example.com/blog" title="Blog" type="third_party">\n${longFiller}\n</untrusted_web_content>`,
      `<untrusted_web_content url="https://example.com/docs/oauth" title="Docs" type="official">\n${officialLine}\n${longFiller}\n</untrusted_web_content>`,
      'Output JSON schema: { "claims": [] }',
    ].join('\n\n');

    expect(prompt.length).toBeGreaterThan(GROQ_MAX_PROMPT_CHARS);
    const compacted = compactPromptForGroq(prompt, GROQ_MAX_PROMPT_CHARS);
    expect(compacted.length).toBeLessThanOrEqual(GROQ_MAX_PROMPT_CHARS + 500);
    expect(compacted).toContain('INSTRUCTIONS: Return valid JSON only.');
    expect(compacted).toContain('Output JSON schema: { "claims": [] }');
    expect(compacted).toContain(officialLine);
  });

  it('forces Groq sizing and output cap when calling Groq on an oversized prompt', async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    process.env.GROQ_API_KEY = 'gsk_fake_test_key';

    let capturedBody: { messages: Array<{ role: string; content: string }>; max_tokens: number } | null = null;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
        capturedBody = JSON.parse(String(init?.body ?? '{}'));
        return new Response(
          JSON.stringify({
            model: 'openai/gpt-oss-120b',
            choices: [{ message: { content: '{"ok":true}' } }],
            usage: { prompt_tokens: 1200, completion_tokens: 20 },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      })
    );

    const bigBody = Array.from({ length: 300 }, (_, i) => `Padding sentence ${i} describing icons and themes.`).join('\n');
    const prompt = `Extract JSON:\n<untrusted_web_content url="https://example.com/docs" title="Docs" type="official">\nRegister an OAuth app via POST /oauth/register.\n${bigBody}\n</untrusted_web_content>`;
    const res = await generateText({
      prompt,
      responseMimeType: 'application/json',
      maxOutputTokens: 8_192,
    });

    expect(res.provider).toBe('groq');
    expect(capturedBody).not.toBeNull();
    const userMsg = capturedBody!.messages.find((m) => m.role === 'user')?.content ?? '';
    expect(userMsg.length).toBeLessThanOrEqual(GROQ_MAX_PROMPT_CHARS + 500);
    expect(userMsg).toContain('Register an OAuth app via POST /oauth/register.');
    expect(capturedBody!.max_tokens).toBeLessThanOrEqual(2_500);
  });

  it('marks extractionFailed as runState=failed, shows Retry message, and blocks saving as a guide', async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    delete process.env.GROQ_API_KEY;

    const guide = await synthesizeGuide({
      resolved: {
        query: 'Linear',
        canonicalName: 'Linear',
        slug: 'linear',
        officialDomains: ['linear.app'],
        websiteUrl: 'https://linear.app',
        developerPortalUrl: 'https://linear.app/developers',
        apiDocsUrls: ['https://linear.app/developers/oauth-2-0-authentication'],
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
        reason: 'OAuth 2.0 documented',
        evidence: [],
      },
      useCase: DEFAULT_USE_CASE,
      research: {
        pages: [
          {
            url: 'https://linear.app/developers/oauth-2-0-authentication',
            finalUrl: 'https://linear.app/developers/oauth-2-0-authentication',
            title: 'Linear OAuth',
            sourceType: 'official',
            normalizedText: 'OAuth 2.0 docs text',
            retrievedAt: '2026-12-23T05:00:00.000Z',
            ok: true,
            statusCode: 200,
            bytesRead: 1200,
            blockedReason: null,
          },
        ],
        blockedPages: [],
        rawClaims: [],
        pageTextMap: new Map(),
        pagesRead: 1,
        pagesBlocked: 0,
        discoveredDeveloperPortalUrl: 'https://linear.app/developers',
        searchQueriesUsed: [],
        extractionFailed: true,
        extractionError: 'Groq HTTP 413: request too large',
        errors: ['Claim extraction failed: Groq HTTP 413: request too large'],
      },
      verified: null,
      probeOutput: makeEmptyProbe(),
      composioResult: makeUnknownComposio(),
      tracker: new TokenUsageTracker(),
      durationMs: 1200,
      partialReasons: ['Claim extraction failed: Groq HTTP 413: request too large'],
    });

    expect(guide.verdictCard.runState).toBe('failed');
    expect(guide.verdictCard.rated).toBe(false);
    expect(guide.verdictCard.difficulty).toBeNull();
    expect(guide.verdictCard.nextAction).toMatch(/Retry/i);
    expect(isExtractionFailedGuide(guide)).toBe(true);
    expect(shouldOverwriteGuide(null, guide)).toBe(false);
  });

  it('runPipeline skips saveGuide and emits clear Retry error + done(slug=null) when extraction fails on both providers', async () => {
    delete process.env.GEMINI_API_KEY;
    delete process.env.GOOGLE_API_KEY;
    process.env.GROQ_API_KEY = 'gsk_fake_test_key';
    delete process.env.TAVILY_API_KEY;

    const events: SSEEvent[] = [];
    const saveGuide = vi.fn(async () => undefined);
    const recordGuideRun = vi.fn(async () => undefined);

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":{"message":"Request too large"}}', { status: 413 }))
    );

    const out = await runPipeline({
      query: 'Linear',
      slug: 'linear',
      useCase: DEFAULT_USE_CASE,
      refresh: true,
      emit: (e) => events.push(e),
      deps: {
        safeFetch: async (url) => ({
          ok: true,
          status: 200,
          finalUrl: url,
          contentType: 'text/html',
          text: '<html><title>Linear Docs</title><body><p>Linear OAuth 2.0 documentation for developer integrations and authorization flows.</p><p>Create an OAuth app in settings and configure redirect URIs and scopes.</p></body></html>',
          bytesRead: 400,
          redirectChain: [],
        }),
        probeOAuth: async () => makeEmptyProbe(),
        checkComposio: async () => makeUnknownComposio(),
        saveGuide,
        recordGuideRun,
      },
    });

    expect(out?.verdictCard.runState).toBe('failed');
    expect(saveGuide).not.toHaveBeenCalled();
    expect(recordGuideRun).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed' }));
    const errEvent = events.find((e) => e.type === 'error');
    expect(errEvent?.type).toBe('error');
    if (errEvent?.type === 'error') {
      expect(errEvent.message).toMatch(/Claim extraction failed on both LLM providers/i);
      expect(errEvent.message).toMatch(/NOT saved as a guide/i);
      expect(errEvent.message).toMatch(/Retry/i);
    }
    const doneEvent = events.find((e) => e.type === 'done');
    expect(doneEvent?.type).toBe('done');
    if (doneEvent?.type === 'done') {
      expect(doneEvent.slug).toBeNull();
    }
  });
});
