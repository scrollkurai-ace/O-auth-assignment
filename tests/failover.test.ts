import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

// Mock `server-only` so Vitest can test src/lib/llm.ts directly outside Next.js RSC bundler
vi.mock('server-only', () => ({}));

import { generateStructured } from '@/lib/llm';

const PingSchema = z.object({
  ok: z.boolean(),
  note: z.string(),
});

describe('Gemini -> Groq failover router (src/lib/llm.ts)', () => {
  const originalFetch = globalThis.fetch;
  const originalGemini = process.env.GEMINI_API_KEY;
  const originalGroq = process.env.GROQ_API_KEY;
  const originalGroqModel = process.env.GROQ_MODEL;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalGemini;
    if (originalGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = originalGroq;
    if (originalGroqModel === undefined) delete process.env.GROQ_MODEL;
    else process.env.GROQ_MODEL = originalGroqModel;
    vi.restoreAllMocks();
  });

  it('automatically fails over to Groq on simulated Gemini 429 and marks searchGrounded=false', async () => {
    process.env.GEMINI_API_KEY = 'fake-gemini-key-123456';
    process.env.GROQ_API_KEY = 'gsk_fake_groq_key_1234567890abcdef';
    process.env.GROQ_MODEL = 'openai/gpt-oss-120b';

    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe('https://api.groq.com/openai/v1/chat/completions');
      const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
      expect(body.response_format).toEqual({ type: 'json_object' });
      return new Response(
        JSON.stringify({
          model: 'openai/gpt-oss-120b',
          choices: [{ message: { content: '{"ok":true,"note":"fallback-ok"}' } }],
          usage: { prompt_tokens: 18, completion_tokens: 9, total_tokens: 27 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    globalThis.fetch = fetchMock;

    const result = await generateStructured({
      prompt: 'Ping',
      schema: PingSchema,
      useSearch: true,
      simulateGemini429: true,
    });

    expect(result.provider).toBe('groq');
    expect(result.fallbackUsed).toBe(true);
    expect(result.searchGrounded).toBe(false);
    expect(result.data).toEqual({ ok: true, note: 'fallback-ok' });
    expect(result.usage.totalTokens).toBe(27);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('runs 1 targeted JSON repair call when initial structured output fails Zod validation', async () => {
    process.env.GEMINI_API_KEY = 'fake-gemini-key-123456';
    process.env.GROQ_API_KEY = 'gsk_fake_groq_key_1234567890abcdef';

    let call = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      call += 1;
      const content =
        call === 1
          ? '{"ok":"not-a-boolean","note":"bad"}'
          : '{"ok":true,"note":"repaired"}';
      return new Response(
        JSON.stringify({
          model: 'openai/gpt-oss-120b',
          choices: [{ message: { content } }],
          usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    globalThis.fetch = fetchMock;

    const result = await generateStructured({
      prompt: 'Ping',
      schema: PingSchema,
      useSearch: false,
      simulateGemini429: true,
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.data).toEqual({ ok: true, note: 'repaired' });
    expect(result.usage.totalTokens).toBe(36);
  });
});
