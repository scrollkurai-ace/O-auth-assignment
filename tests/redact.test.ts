import { describe, expect, it } from 'vitest';
import { redactDeep, redactSecrets } from '@/lib/security/redact';

describe('redactSecrets', () => {
  it('redacts Gemini, Groq, Supabase, Bearer, JWT, sk- and client_secret values', () => {
    const sample = [
      'gemini=AIzaSyDummyKey1234567890abcdefghij',
      'aq=AQ.Ab8RN6DummyToken1234567890abcdefghij',
      'groq=gsk_DummyGroqKey1234567890abcdefghijklmnop',
      'supa=sb_secret_DummySupabaseKey123456789',
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdef1234567890abcdef',
      'openai=sk-DummyOpenAIKey1234567890abcdef',
      'client_secret=super_secret_value_123',
    ].join(' ');

    const scrubbed = redactSecrets(sample);
    expect(scrubbed).not.toContain('AIzaSyDummyKey');
    expect(scrubbed).not.toContain('AQ.Ab8RN6DummyToken');
    expect(scrubbed).not.toContain('gsk_DummyGroqKey');
    expect(scrubbed).not.toContain('sb_secret_DummySupabaseKey');
    expect(scrubbed).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(scrubbed).not.toContain('sk-DummyOpenAIKey');
    expect(scrubbed).not.toContain('super_secret_value_123');
    expect(scrubbed).toContain('[REDACTED_GEMINI_KEY]');
    expect(scrubbed).toContain('[REDACTED_GROQ_KEY]');
    expect(scrubbed).toContain('[REDACTED_SUPABASE_KEY]');
    expect(scrubbed).toContain('[REDACTED_SECRET]');
  });

  it('redacts literal configured env secrets recursively in objects', () => {
    const prev = process.env.GROQ_API_KEY;
    process.env.GROQ_API_KEY = 'custom-secret-env-value-xyz';
    try {
      const cleaned = redactDeep({
        nested: ['ok', { err: 'leaked custom-secret-env-value-xyz here' }],
      });
      expect(JSON.stringify(cleaned)).not.toContain('custom-secret-env-value-xyz');
      expect(JSON.stringify(cleaned)).toContain('[REDACTED_GROQ_API_KEY]');
    } finally {
      if (prev === undefined) delete process.env.GROQ_API_KEY;
      else process.env.GROQ_API_KEY = prev;
    }
  });
});
