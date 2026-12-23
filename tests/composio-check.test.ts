import { afterEach, describe, expect, it } from 'vitest';
import type { SafeFetchFn } from '@/lib/interfaces';
import { checkComposio } from '@/lib/probes/composio-check';

describe('Phase 2E: Composio API v3 composio_managed_auth_schemes check', () => {
  const origKey = process.env.COMPOSIO_API_KEY;

  afterEach(() => {
    if (origKey === undefined) delete process.env.COMPOSIO_API_KEY;
    else process.env.COMPOSIO_API_KEY = origKey;
  });

  it('returns Unknown without making any network call when COMPOSIO_API_KEY is unset', async () => {
    delete process.env.COMPOSIO_API_KEY;
    let called = false;
    const mockFetch: SafeFetchFn = async (url) => {
      called = true;
      return {
        ok: true,
        status: 200,
        finalUrl: url,
        contentType: 'application/json',
        text: '{}',
        bytesRead: 2,
        redirectChain: [],
      };
    };

    const res = await checkComposio('Instagram', 'instagram', undefined, mockFetch);
    expect(called).toBe(false);
    expect(res.check.status).toBe('unknown');
    expect(res.check.toolkitSlug).toBeNull();
    expect(res.evidence[0].tag).toBe('UNKNOWN');
  });

  it('returns Unknown without calling the network when COMPOSIO_API_KEY does not start with ak_', async () => {
    process.env.COMPOSIO_API_KEY = 'ck_legacy_not_platform_key';
    let called = false;
    const mockFetch: SafeFetchFn = async (url) => {
      called = true;
      return { ok: true, status: 200, finalUrl: url, contentType: 'application/json', text: '{}', bytesRead: 2, redirectChain: [] };
    };
    const res = await checkComposio('Gmail', 'gmail', undefined, mockFetch);
    expect(called).toBe(false);
    expect(res.check.status).toBe('unknown');
    expect(res.evidence[0].tag).toBe('UNKNOWN');
  });

  it('returns Unknown on HTTP 401/500 or non-matching slug (e.g. plaid_mcp vs plaid)', async () => {
    process.env.COMPOSIO_API_KEY = 'ak_test_fake_key_12345';

    const authErrFetch: SafeFetchFn = async (url) => ({
      ok: false,
      status: 401,
      finalUrl: url,
      contentType: 'application/json',
      text: '{"error":"unauthorized"}',
      bytesRead: 24,
      redirectChain: [],
    });
    const r401 = await checkComposio('QuickBooks', 'quickbooks', undefined, authErrFetch);
    expect(r401.check.status).toBe('unknown');
    expect(r401.evidence[0].tag).toBe('UNKNOWN');

    const mismatchFetch: SafeFetchFn = async (url) => ({
      ok: true,
      status: 200,
      finalUrl: url,
      contentType: 'application/json',
      text: JSON.stringify({
        slug: 'plaid_mcp',
        composio_managed_auth_schemes: ['OAUTH2'],
      }),
      bytesRead: 64,
      redirectChain: [],
    });
    const rMismatch = await checkComposio('Plaid', 'plaid', undefined, mismatchFetch);
    expect(rMismatch.check.status).toBe('unknown');
    expect(rMismatch.check.toolkitSlug).toBeNull();
    expect(rMismatch.evidence[0].tag).toBe('UNKNOWN');
  });

  it('returns Unknown when composio_managed_auth_schemes field is absent', async () => {
    process.env.COMPOSIO_API_KEY = 'ak_test_fake_key_12345';
    const missingFieldFetch: SafeFetchFn = async (url) => ({
      ok: true,
      status: 200,
      finalUrl: url,
      contentType: 'application/json',
      text: JSON.stringify({ slug: 'gmail', name: 'Gmail' }),
      bytesRead: 32,
      redirectChain: [],
    });
    const res = await checkComposio('Gmail', 'gmail', undefined, missingFieldFetch);
    expect(res.check.status).toBe('unknown');
    expect(res.evidence[0].tag).toBe('UNKNOWN');
  });

  it('returns not_available when exact slug has empty or non-OAuth managed auth schemes', async () => {
    process.env.COMPOSIO_API_KEY = 'ak_test_fake_key_12345';
    const emptyFetch: SafeFetchFn = async (url) => ({
      ok: true,
      status: 200,
      finalUrl: url,
      contentType: 'application/json',
      text: JSON.stringify({ slug: 'resend', composio_managed_auth_schemes: [] }),
      bytesRead: 48,
      redirectChain: [],
    });
    const res = await checkComposio('Resend', 'resend', undefined, emptyFetch);
    expect(res.check.status).toBe('not_available');
    expect(res.check.toolkitSlug).toBe('resend');
    expect(res.evidence[0].tag).toBe('TESTED');
  });

  it('returns available with TESTED probe when exact slug includes OAUTH2', async () => {
    process.env.COMPOSIO_API_KEY = 'ak_test_fake_key_12345';
    const okFetch: SafeFetchFn = async (url, opts) => {
      expect(url).toBe('https://backend.composio.dev/api/v3.1/toolkits/gmail');
      expect(opts?.headers?.['x-api-key']).toBe('ak_test_fake_key_12345');
      return {
        ok: true,
        status: 200,
        finalUrl: url,
        contentType: 'application/json',
        text: JSON.stringify({
          slug: 'gmail',
          composio_managed_auth_schemes: ['OAUTH2'],
        }),
        bytesRead: 58,
        redirectChain: [],
      };
    };

    const res = await checkComposio('Gmail', 'gmail', undefined, okFetch);
    expect(res.check.status).toBe('available');
    expect(res.check.toolkitSlug).toBe('gmail');
    expect(res.evidence[0].tag).toBe('TESTED');
    expect(res.probe.ok).toBe(true);
    expect(typeof res.probe.latencyMs).toBe('number');
  });
});
