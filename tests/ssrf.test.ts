import { describe, expect, it, vi } from 'vitest';
import {
  SAFE_FETCH_USER_AGENT,
  isBlockedIp,
  safeFetch,
  validateTargetUrl,
  type DnsLookupFn,
} from '@/lib/security/ssrf';
import {
  _resetRateLimitStateForTests,
  acquireJobSlot,
  checkRateLimit,
  getClientIp,
} from '@/lib/security/rate-limit';
import { checkComposio } from '@/lib/probes/composio-check';
import { probeOAuth } from '@/lib/probes/oauth-probe';
import type { SafeFetchFn } from '@/lib/interfaces';

const PUBLIC_DNS: DnsLookupFn = async () => [{ address: '93.184.216.34', family: 4 }];

describe('isBlockedIp', () => {
  it('blocks loopback, unspecified, RFC1918, link-local, metadata, CGNAT, multicast, and reserved IPv4', () => {
    const blocked = [
      '0.0.0.0',
      '0.10.20.30',
      '10.0.0.1',
      '10.255.255.254',
      '100.64.0.1',
      '100.127.255.254',
      '127.0.0.1',
      '127.255.255.254',
      '169.254.0.1',
      '169.254.169.254',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.0.1',
      '192.168.255.254',
      '198.18.0.1',
      '224.0.0.1',
      '239.255.255.255',
      '240.0.0.1',
      '255.255.255.255',
    ];
    for (const ip of blocked) {
      expect(isBlockedIp(ip), `expected ${ip} to be blocked`).toBe(true);
    }
  });

  it('blocks IPv6 loopback, unspecified, ULA, link-local, multicast, bracketed, and IPv4-mapped private addresses', () => {
    const blocked = [
      '::',
      '::1',
      '[::1]',
      'fc00::1',
      'fd12:3456:789a::1',
      'fe80::1',
      'fe80::1%eth0',
      '[fe80::1]',
      'ff02::1',
      '::ffff:127.0.0.1',
      '::ffff:7f00:1',
      '::ffff:169.254.169.254',
      '::ffff:10.0.0.5',
      '[::ffff:192.168.1.1]',
      '::127.0.0.1',
      '64:ff9b::127.0.0.1',
      '2002:7f00:0001::',
    ];
    for (const ip of blocked) {
      expect(isBlockedIp(ip), `expected ${ip} to be blocked`).toBe(true);
    }
  });

  it('allows public IPv4, public IPv6, and IPv4-mapped public addresses', () => {
    const allowed = [
      '1.1.1.1',
      '8.8.8.8',
      '93.184.216.34',
      '100.63.255.255',
      '100.128.0.1',
      '172.15.255.255',
      '172.32.0.1',
      '2606:2800:220:1:248:1893:25c8:1946',
      '2606:4700::1111',
      '[2606:4700::1111]',
      '::ffff:93.184.216.34',
      '::ffff:0808:0808',
    ];
    for (const ip of allowed) {
      expect(isBlockedIp(ip), `expected ${ip} to be allowed`).toBe(false);
    }
  });

  it('fails closed on invalid/malformed strings', () => {
    expect(isBlockedIp('')).toBe(true);
    expect(isBlockedIp('not-an-ip')).toBe(true);
    expect(isBlockedIp('999.999.999.999')).toBe(true);
  });
});

describe('validateTargetUrl', () => {
  it('blocks non-http(s) schemes', async () => {
    for (const badUrl of [
      'file:///etc/passwd',
      'ftp://example.com/file',
      'javascript:alert(1)',
      'data:text/html,<h1>hi</h1>',
      'gopher://127.0.0.1:70/',
    ]) {
      const res = await validateTargetUrl(badUrl, PUBLIC_DNS);
      expect(res.ok, badUrl).toBe(false);
      expect(res.reason).toMatch(/scheme/i);
    }
  });

  it('rejects embedded credentials in URLs', async () => {
    const res1 = await validateTargetUrl('https://user:pass@example.com/docs', PUBLIC_DNS);
    const res2 = await validateTargetUrl('https://token@example.com/docs', PUBLIC_DNS);
    expect(res1.ok).toBe(false);
    expect(res1.reason).toMatch(/credentials/i);
    expect(res2.ok).toBe(false);
  });

  it('blocks internal hostnames and cloud metadata names', async () => {
    const blockedHosts = [
      'http://localhost/admin',
      'http://api.localhost/',
      'http://localhost./',
      'http://metadata.google.internal/computeMetadata/v1/',
      'http://printer.local/',
      'http://service.internal/',
    ];
    for (const url of blockedHosts) {
      const res = await validateTargetUrl(url, PUBLIC_DNS);
      expect(res.ok, url).toBe(false);
      expect(res.reason).toBeTruthy();
    }
  });

  it('blocks private/loopback/metadata IP literals directly including integer/hex representations', async () => {
    const blocked = [
      'http://127.0.0.1/',
      'http://10.0.0.1/',
      'http://172.16.5.4/',
      'http://192.168.1.10/',
      'http://169.254.169.254/latest/meta-data/',
      'http://100.64.0.1/',
      'http://[::1]/',
      'http://[fc00::1]/',
      'http://[fe80::1]/',
      'http://[::ffff:127.0.0.1]/',
      'http://2130706433/', // 127.0.0.1 decimal integer
    ];
    const dnsSpy = vi.fn(PUBLIC_DNS);
    for (const url of blocked) {
      const res = await validateTargetUrl(url, dnsSpy);
      expect(res.ok, url).toBe(false);
    }
    expect(dnsSpy).not.toHaveBeenCalled();
  });

  it('blocks when DNS returns any private IP, empty list, or throws', async () => {
    const mixedDns: DnsLookupFn = async () => [
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.2', family: 4 },
    ];
    const r1 = await validateTargetUrl('https://dual.example.com/', mixedDns);
    expect(r1.ok).toBe(false);
    expect(r1.reason).toMatch(/10\.0\.0\.2/);

    const r2 = await validateTargetUrl('https://empty.example.com/', async () => []);
    expect(r2.ok).toBe(false);

    const r3 = await validateTargetUrl('https://err.example.com/', async () => {
      throw new Error('ENOTFOUND');
    });
    expect(r3.ok).toBe(false);
    expect(r3.reason).toMatch(/DNS resolution failed/i);
  });

  it('blocks non-standard ports (only 80/443 allowed)', async () => {
    for (const badPortUrl of [
      'https://example.com:8443/docs',
      'http://example.com:8080/api',
      'http://example.com:6379/',
    ]) {
      const res = await validateTargetUrl(badPortUrl, PUBLIC_DNS);
      expect(res.ok, badPortUrl).toBe(false);
      expect(res.reason).toMatch(/port/i);
    }
    const ok80 = await validateTargetUrl('http://example.com:80/', PUBLIC_DNS);
    const ok443 = await validateTargetUrl('https://example.com:443/', PUBLIC_DNS);
    expect(ok80.ok).toBe(true);
    expect(ok443.ok).toBe(true);
  });

  it('allows valid public HTTPS URLs and public IP literals', async () => {
    const r1 = await validateTargetUrl('https://docs.example.com/oauth', PUBLIC_DNS);
    expect(r1.ok).toBe(true);
    expect(r1.resolvedIps).toEqual(['93.184.216.34']);

    const r2 = await validateTargetUrl('https://93.184.216.34/.well-known/openid-configuration', PUBLIC_DNS);
    expect(r2.ok).toBe(true);
    expect(r2.resolvedIps).toEqual(['93.184.216.34']);
  });
});

describe('safeFetch', () => {
  it('sends clean User-Agent with redirect: manual and reads public response', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('User-Agent')).toBe(SAFE_FETCH_USER_AGENT);
      expect(init?.redirect).toBe('manual');
      return new Response('{"issuer":"https://auth.example.com"}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const res = await safeFetch('https://auth.example.com/.well-known/oauth-authorization-server', {
      dnsLookup: PUBLIC_DNS,
      fetchImpl: fetchMock,
    });

    expect(res.ok).toBe(true);
    expect(res.status).toBe(200);
    expect(res.text).toContain('issuer');
    expect(res.redirectChain).toEqual([]);
  });

  it('blocks redirect to internal/metadata host (SSRF hop bypass)', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response('', {
        status: 302,
        headers: { location: 'http://169.254.169.254/latest/meta-data/iam/' },
      });
    });

    const res = await safeFetch('https://public.example.com/start', {
      dnsLookup: PUBLIC_DNS,
      fetchImpl: fetchMock,
    });

    expect(res.ok).toBe(false);
    expect(res.blockedReason).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('blocks DNS rebinding between redirect hops for the same hostname', async () => {
    let lookupCount = 0;
    const rebindingDns: DnsLookupFn = async () => {
      lookupCount += 1;
      return lookupCount === 1
        ? [{ address: '93.184.216.34', family: 4 }]
        : [{ address: '127.0.0.1', family: 4 }];
    };

    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response('', {
        status: 302,
        headers: { location: 'https://rebind.example.com/step2' },
      });
    });

    const res = await safeFetch('https://rebind.example.com/step1', {
      dnsLookup: rebindingDns,
      fetchImpl: fetchMock,
    });

    expect(res.ok).toBe(false);
    expect(res.blockedReason).toMatch(/127\.0\.0\.1/);
    expect(lookupCount).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('enforces max 5 redirect cap even if caller requests more', async () => {
    let hop = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      hop += 1;
      return new Response('', {
        status: 302,
        headers: { location: `https://public.example.com/hop/${hop}` },
      });
    });

    const res = await safeFetch('https://public.example.com/start', {
      dnsLookup: PUBLIC_DNS,
      fetchImpl: fetchMock,
      maxRedirects: 20,
    });

    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/redirect/i);
    expect(res.redirectChain).toHaveLength(5);
    expect(fetchMock).toHaveBeenCalledTimes(6); // initial + 5 hops
  });

  it('enforces maxBytes limit via streaming body', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response('x'.repeat(2_000), {
        status: 200,
        headers: { 'content-type': 'text/plain' },
      });
    });

    const res = await safeFetch('https://public.example.com/big', {
      dnsLookup: PUBLIC_DNS,
      fetchImpl: fetchMock,
      maxBytes: 256,
    });

    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/maxBytes/i);
    expect(res.text).toBe('');
  });

  it('handles timeouts gracefully without throwing', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    });

    const res = await safeFetch('https://slow.example.com/', {
      dnsLookup: PUBLIC_DNS,
      fetchImpl: fetchMock,
      timeoutMs: 120,
    });

    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/timed out/i);
  });
});

describe('rate-limit', () => {
  it('enforces per-IP sliding window and idempotent concurrency slots', () => {
    _resetRateLimitStateForTests();
    const prevRate = process.env.RATE_LIMIT_MAX_PER_HOUR;
    const prevConc = process.env.MAX_CONCURRENT_JOBS;
    process.env.RATE_LIMIT_MAX_PER_HOUR = '2';
    process.env.MAX_CONCURRENT_JOBS = '1';

    try {
      const req = new Request('https://app.example.com/api/generate', {
        headers: { 'x-forwarded-for': '203.0.113.10, 10.0.0.1' },
      });
      expect(getClientIp(req)).toBe('203.0.113.10');

      const t0 = 1_000_000;
      expect(checkRateLimit('203.0.113.10', t0).allowed).toBe(true);
      expect(checkRateLimit('203.0.113.10', t0 + 1000).allowed).toBe(true);
      const denied = checkRateLimit('203.0.113.10', t0 + 2000);
      expect(denied.allowed).toBe(false);
      expect(denied.remaining).toBe(0);
      expect(checkRateLimit('203.0.113.10', t0 + 3_600_001).allowed).toBe(true);

      const s1 = acquireJobSlot();
      expect(s1.acquired).toBe(true);
      const s2 = acquireJobSlot();
      expect(s2.acquired).toBe(false);
      s1.release();
      s1.release(); // idempotent
      const s3 = acquireJobSlot();
      expect(s3.acquired).toBe(true);
      s3.release();
    } finally {
      if (prevRate === undefined) delete process.env.RATE_LIMIT_MAX_PER_HOUR;
      else process.env.RATE_LIMIT_MAX_PER_HOUR = prevRate;
      if (prevConc === undefined) delete process.env.MAX_CONCURRENT_JOBS;
      else process.env.MAX_CONCURRENT_JOBS = prevConc;
      _resetRateLimitStateForTests();
    }
  });
});

describe('read-only probes smoke checks', () => {
  it('probeOAuth parses discovery metadata and runs dummy read-only endpoint checks', async () => {
    const mockFetch: SafeFetchFn = async (url, options) => {
      if (url.endsWith('/.well-known/oauth-authorization-server')) {
        return {
          ok: true,
          status: 200,
          finalUrl: url,
          contentType: 'application/json',
          text: JSON.stringify({
            issuer: 'https://auth.demo.example',
            authorization_endpoint: 'https://auth.demo.example/authorize',
            token_endpoint: 'https://auth.demo.example/token',
            registration_endpoint: 'https://auth.demo.example/register',
            code_challenge_methods_supported: ['S256'],
          }),
          bytesRead: 200,
          redirectChain: [],
        };
      }
      if (url.startsWith('https://auth.demo.example/authorize')) {
        expect(url).toContain('client_id=oauth-readiness-probe-invalid');
        return {
          ok: false,
          status: 302,
          finalUrl: url,
          contentType: 'text/html',
          text: '',
          bytesRead: 0,
          redirectChain: [],
        };
      }
      if (url === 'https://auth.demo.example/token') {
        expect(options?.method).toBe('POST');
        expect(options?.body).toContain('oauth-readiness-probe-invalid');
        return {
          ok: false,
          status: 401,
          finalUrl: url,
          contentType: 'application/json',
          text: '{"error":"invalid_client"}',
          bytesRead: 26,
          redirectChain: [],
        };
      }
      if (url.startsWith('https://developers.demo.example')) {
        return {
          ok: true,
          status: 200,
          finalUrl: 'https://accounts.demo.example/login',
          contentType: 'text/html',
          text: '<html><body>Sign in</body></html>',
          bytesRead: 33,
          redirectChain: ['https://accounts.demo.example/login'],
        };
      }
      return {
        ok: false,
        status: 404,
        finalUrl: url,
        contentType: 'text/plain',
        text: 'Not found',
        bytesRead: 9,
        redirectChain: [],
      };
    };

    const result = await probeOAuth(
      {
        query: 'DemoApp',
        canonicalName: 'DemoApp',
        slug: 'demoapp',
        officialDomains: ['demo.example'],
        websiteUrl: 'https://demo.example',
        developerPortalUrl: 'https://developers.demo.example',
        apiDocsUrls: [],
        ambiguous: false,
        candidates: [],
        confidence: 'high',
        note: null,
      },
      undefined,
      mockFetch
    );

    expect(result.supportsPkce).toBe(true);
    expect(result.supportsDcr).toBe(true);
    expect(result.authorizationEndpoint).toBe('https://auth.demo.example/authorize');
    expect(result.tokenEndpoint).toBe('https://auth.demo.example/token');
    expect(result.portalWallDetected).toBe(true);
    expect(result.evidence.every((e) => e.tag === 'TESTED')).toBe(true);
    // Ensure we never POST to registration_endpoint
    expect(result.probes.some((p) => p.url.includes('/register'))).toBe(false);
  });

  it('checkComposio returns unknown cleanly on unreachable or JS-only docs', async () => {
    const mockFetch: SafeFetchFn = async (url) => ({
      ok: true,
      status: 200,
      finalUrl: url,
      contentType: 'text/html',
      text: '<html><body><div id="__next"></div><script>/* app */</script></body></html>',
      bytesRead: 72,
      redirectChain: [],
    });

    const res = await checkComposio('MysteryApp', 'mysteryapp', undefined, mockFetch);
    expect(res.check.status).toBe('unknown');
    expect(res.evidence[0].tag).toBe('UNKNOWN');
    expect(res.evidence[0].howToVerify).toBeTruthy();
  });
});
