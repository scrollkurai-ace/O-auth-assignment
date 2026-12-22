import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

vi.mock('server-only', () => ({}));

import {
  buildJsonRepairPrompt,
  isTransientLlmStatus,
  parseRetryAfterMs,
  withTransientRetry,
} from '@/lib/llm-core';
import { generateStructured } from '@/lib/llm';
import { redactSecrets } from '@/lib/security/redact';

const PingSchema = z.object({
  ok: z.boolean(),
  note: z.string(),
});

describe('Phase 2C: LLM retries, Retry-After, structured schema repair, and org redaction', () => {
  const originalFetch = globalThis.fetch;
  const originalGemini = process.env.GEMINI_API_KEY;
  const originalGroq = process.env.GROQ_API_KEY;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalGemini;
    if (originalGroq === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = originalGroq;
    vi.restoreAllMocks();
  });

  it('treats 429, 500, 502, 503, and 504 as transient failover statuses', () => {
    for (const s of [429, 500, 502, 503, 504]) {
      expect(isTransientLlmStatus(s)).toBe(true);
    }
    for (const s of [400, 401, 403, 404, 200, null]) {
      expect(isTransientLlmStatus(s)).toBe(false);
    }
  });

  it('parses Retry-After header seconds and caps delay safely', () => {
    expect(parseRetryAfterMs('2', 8_000)).toBe(2_000);
    expect(parseRetryAfterMs('30', 8_000)).toBe(8_000);
    expect(parseRetryAfterMs('invalid', 8_000)).toBeNull();
    expect(parseRetryAfterMs(null, 8_000)).toBeNull();
  });

  it('retries 429 honoring Retry-After and stops immediately on non-transient 400', async () => {
    const slept: number[] = [];
    let calls = 0;

    const val = await withTransientRetry(
      async () => {
        calls += 1;
        if (calls === 1) {
          const e = new Error('HTTP 429') as Error & { status?: number; retryAfterMs?: number };
          e.status = 429;
          e.retryAfterMs = 1500;
          throw e;
        }
        return 'ok';
      },
      {
        maxRetries: 2,
        maxDelayMs: 6_000,
        sleep: async (ms) => {
          slept.push(ms);
        },
      }
    );

    expect(val).toBe('ok');
    expect(calls).toBe(2);
    expect(slept).toEqual([1500]);

    let nonTransientCalls = 0;
    await expect(
      withTransientRetry(
        async () => {
          nonTransientCalls += 1;
          const e = new Error('Bad Request') as Error & { status?: number };
          e.status = 400;
          throw e;
        },
        { maxRetries: 2, sleep: async () => undefined }
      )
    ).rejects.toThrow('Bad Request');
    expect(nonTransientCalls).toBe(1);
  });

  it('retries Groq HTTP 429 honoring Retry-After header before succeeding', async () => {
    process.env.GEMINI_API_KEY = 'fake-gemini-key-123456';
    process.env.GROQ_API_KEY = 'gsk_fake_groq_key_1234567890abcdef';

    let call = 0;
    globalThis.fetch = vi.fn<typeof fetch>(async () => {
      call += 1;
      if (call === 1) {
        return new Response(
          JSON.stringify({ error: { message: 'rate limit on org_01ABCDEF1234567890' } }),
          { status: 429, headers: { 'retry-after': '0' } }
        );
      }
      return new Response(
        JSON.stringify({
          model: 'openai/gpt-oss-120b',
          choices: [{ message: { content: '{"ok":true,"note":"retried"}' } }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });

    const res = await generateStructured({
      prompt: 'Ping',
      schema: PingSchema,
      simulateGemini429: true,
    });
    expect(call).toBe(2);
    expect(res.data).toEqual({ ok: true, note: 'retried' });
  });

  it('includes the target JSON schema in JSON repair prompts', () => {
    const prompt = buildJsonRepairPrompt('Expected boolean', '{"ok":"nope"}', PingSchema);
    expect(prompt).toContain('Target JSON Schema:');
    expect(prompt).toContain('"boolean"');
    expect(prompt).toContain('Expected boolean');
  });

  it('redacts raw org_ IDs and COMPOSIO_API_KEY env values', () => {
    process.env.COMPOSIO_API_KEY = 'comp_secret_test_value_99999';
    const cleaned = redactSecrets(
      'Limit on org_01JH8EXAMPLE123456 with key comp_secret_test_value_99999'
    );
    expect(cleaned).not.toContain('org_01JH8EXAMPLE123456');
    expect(cleaned).not.toContain('comp_secret_test_value_99999');
    expect(cleaned).toContain('[REDACTED_ORG_ID]');
    expect(cleaned).toContain('[REDACTED_COMPOSIO_API_KEY]');
    delete process.env.COMPOSIO_API_KEY;
  });
});
