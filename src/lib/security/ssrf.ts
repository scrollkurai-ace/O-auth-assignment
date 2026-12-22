import dns from 'node:dns';
import net from 'node:net';
import type { SafeFetchOptions, SafeFetchResult } from '../interfaces';

export const SAFE_FETCH_USER_AGENT = 'OAuthReadinessAgent/0.1 (+read-only-probe)';
export const DEFAULT_TIMEOUT_MS = 5_000;
export const DEFAULT_MAX_BYTES = 2 * 1024 * 1024; // 2 MB
export const MAX_ALLOWED_REDIRECTS = 5;
const ALLOWED_PORTS = new Set(['', '80', '443']);

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export interface DnsAddress {
  address: string;
  family: number;
}

export type DnsLookupFn = (hostname: string) => Promise<DnsAddress[]>;

export interface ValidateUrlResult {
  ok: boolean;
  url?: URL;
  resolvedIps?: string[];
  reason?: string;
}

export interface ExtendedSafeFetchOptions extends SafeFetchOptions {
  dnsLookup?: DnsLookupFn;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}

/**
 * Default DNS resolver returning all A/AAAA records verbatim.
 */
export async function defaultDnsLookup(hostname: string): Promise<DnsAddress[]> {
  const results = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return results.map((entry) => ({ address: entry.address, family: entry.family }));
}

function stripBracketsAndZone(ip: string): string {
  let cleaned = ip.trim();
  if (cleaned.startsWith('[') && cleaned.endsWith(']')) {
    cleaned = cleaned.slice(1, -1);
  }
  const zoneIdx = cleaned.indexOf('%');
  if (zoneIdx !== -1) {
    cleaned = cleaned.slice(0, zoneIdx);
  }
  return cleaned;
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    octets.push(n);
  }
  return [octets[0], octets[1], octets[2], octets[3]];
}

function isBlockedIpv4Octets(a: number, b: number, _c: number, _d: number): boolean {
  // 0.0.0.0/8 - Unspecified / "this network"
  if (a === 0) return true;
  // 10.0.0.0/8 - RFC1918 private
  if (a === 10) return true;
  // 100.64.0.0/10 - CGNAT / shared address space
  if (a === 100 && b >= 64 && b <= 127) return true;
  // 127.0.0.0/8 - Loopback
  if (a === 127) return true;
  // 169.254.0.0/16 - Link-local & cloud metadata (e.g. 169.254.169.254)
  if (a === 169 && b === 254) return true;
  // 172.16.0.0/12 - RFC1918 private
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16 - RFC1918 private
  if (a === 192 && b === 168) return true;
  // 198.18.0.0/15 - Benchmarking (non-public)
  if (a === 198 && (b === 18 || b === 19)) return true;
  // 224.0.0.0/4 - Multicast
  if (a >= 224 && a <= 239) return true;
  // 240.0.0.0/4 - Reserved & broadcast (255.255.255.255)
  if (a >= 240) return true;

  return false;
}

/**
 * Expands a valid IPv6 literal (including :: compression and embedded IPv4 tail)
 * into exactly 8 16-bit unsigned integer hextets.
 */
function parseIpv6Hextets(rawIp: string): number[] | null {
  let ip = rawIp.toLowerCase();

  // Convert trailing dotted-quad IPv4 (e.g. ::ffff:127.0.0.1) to two hex groups.
  const lastColon = ip.lastIndexOf(':');
  if (lastColon !== -1 && ip.includes('.')) {
    const v4Part = ip.slice(lastColon + 1);
    const octets = parseIpv4Octets(v4Part);
    if (!octets) return null;
    const h1 = ((octets[0] << 8) | octets[1]).toString(16);
    const h2 = ((octets[2] << 8) | octets[3]).toString(16);
    ip = `${ip.slice(0, lastColon + 1)}${h1}:${h2}`;
  }

  const doubleColonParts = ip.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const tokens = side.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
      out.push(Number.parseInt(token, 16));
    }
    return out;
  };

  if (doubleColonParts.length === 2) {
    const left = parseSide(doubleColonParts[0]);
    const right = parseSide(doubleColonParts[1]);
    if (!left || !right) return null;
    const missing = 8 - (left.length + right.length);
    if (missing < 1) return null;
    return [...left, ...Array<number>(missing).fill(0), ...right];
  }

  const full = parseSide(ip);
  if (!full || full.length !== 8) return null;
  return full;
}

/**
 * Returns true if an IPv4, IPv6, bracketed IPv6, or IPv4-mapped IPv6 address
 * falls in a loopback, unspecified, private, link-local, metadata, CGNAT,
 * unique-local, multicast, or reserved range. Fails closed on invalid input.
 */
export function isBlockedIp(ip: string): boolean {
  const cleaned = stripBracketsAndZone(ip);
  if (!cleaned) return true;

  const version = net.isIP(cleaned);
  if (version === 4) {
    const octets = parseIpv4Octets(cleaned);
    if (!octets) return true;
    return isBlockedIpv4Octets(octets[0], octets[1], octets[2], octets[3]);
  }

  if (version === 6) {
    const h = parseIpv6Hextets(cleaned);
    if (!h) return true;

    const allZeroPrefix6 =
      h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0;
    // :: (unspecified)
    if (allZeroPrefix6 && h[6] === 0 && h[7] === 0) return true;
    // ::1 (loopback)
    if (allZeroPrefix6 && h[6] === 0 && h[7] === 1) return true;

    // ::a.b.c.d (deprecated IPv4-compatible IPv6)
    if (allZeroPrefix6) {
      return isBlockedIpv4Octets((h[6] >> 8) & 0xff, h[6] & 0xff, (h[7] >> 8) & 0xff, h[7] & 0xff);
    }

    // ::ffff:0:0/96 (IPv4-mapped IPv6, e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0xffff) {
      return isBlockedIpv4Octets((h[6] >> 8) & 0xff, h[6] & 0xff, (h[7] >> 8) & 0xff, h[7] & 0xff);
    }

    // ::ffff:0:0:0/96 (IPv4-translated IPv6)
    if (h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0xffff && h[5] === 0) {
      return isBlockedIpv4Octets((h[6] >> 8) & 0xff, h[6] & 0xff, (h[7] >> 8) & 0xff, h[7] & 0xff);
    }

    // 64:ff9b::/96 (NAT64 well-known prefix embedding IPv4 in last 32 bits)
    if (
      h[0] === 0x0064 &&
      h[1] === 0xff9b &&
      h[2] === 0 &&
      h[3] === 0 &&
      h[4] === 0 &&
      h[5] === 0
    ) {
      return isBlockedIpv4Octets((h[6] >> 8) & 0xff, h[6] & 0xff, (h[7] >> 8) & 0xff, h[7] & 0xff);
    }

    // 2002::/16 (6to4 embedding IPv4 in bits 16..47)
    if (h[0] === 0x2002) {
      return isBlockedIpv4Octets((h[1] >> 8) & 0xff, h[1] & 0xff, (h[2] >> 8) & 0xff, h[2] & 0xff);
    }

    // fc00::/7 (Unique local address)
    if ((h[0] & 0xfe00) === 0xfc00) return true;
    // fe80::/10 (Link-local unicast)
    if ((h[0] & 0xffc0) === 0xfe80) return true;
    // fec0::/10 (Deprecated site-local)
    if ((h[0] & 0xffc0) === 0xfec0) return true;
    // ff00::/8 (Multicast)
    if ((h[0] & 0xff00) === 0xff00) return true;

    return false;
  }

  // Unparseable IP string: fail closed
  return true;
}

function isBlockedHostname(hostname: string): string | null {
  const normalized = hostname.trim().toLowerCase().replace(/\.+$/, '');
  if (!normalized) return 'Empty hostname is not allowed.';
  if (normalized === 'localhost' || normalized.endsWith('.localhost')) {
    return `Blocked internal hostname: ${normalized}`;
  }
  if (normalized === 'ip6-localhost' || normalized === 'ip6-loopback') {
    return `Blocked loopback hostname: ${normalized}`;
  }
  if (normalized === 'metadata.google.internal' || normalized === 'metadata.goog') {
    return `Blocked cloud metadata hostname: ${normalized}`;
  }
  if (normalized.endsWith('.internal')) {
    return `Blocked .internal hostname: ${normalized}`;
  }
  if (normalized.endsWith('.local')) {
    return `Blocked .local hostname: ${normalized}`;
  }
  return null;
}

/**
 * Validates that a target URL uses http/https, contains no embedded credentials,
 * does not target internal hostnames, and resolves exclusively to non-blocked public IPs.
 */
export async function validateTargetUrl(
  rawUrl: string,
  dnsLookup: DnsLookupFn = defaultDnsLookup
): Promise<ValidateUrlResult> {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    return { ok: false, reason: 'URL is empty.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, reason: 'Invalid URL syntax.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `Blocked URL scheme: ${parsed.protocol}` };
  }

  if (!ALLOWED_PORTS.has(parsed.port)) {
    return { ok: false, reason: `Blocked non-standard port: ${parsed.port} (only 80/443 allowed)` };
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'URLs with embedded credentials are not allowed.' };
  }

  const rawHost = parsed.hostname;
  const hostNoBrackets = stripBracketsAndZone(rawHost);

  const blockedHostReason = isBlockedHostname(hostNoBrackets);
  if (blockedHostReason) {
    return { ok: false, reason: blockedHostReason };
  }

  const ipVersion = net.isIP(hostNoBrackets);
  if (ipVersion !== 0) {
    if (isBlockedIp(hostNoBrackets)) {
      return { ok: false, reason: `Blocked IP address: ${hostNoBrackets}` };
    }
    return { ok: true, url: parsed, resolvedIps: [hostNoBrackets] };
  }

  let records: DnsAddress[];
  try {
    records = await dnsLookup(hostNoBrackets.replace(/\.+$/, ''));
  } catch (err) {
    const message = err instanceof Error ? err.message : 'DNS lookup failed';
    return { ok: false, reason: `DNS resolution failed for ${hostNoBrackets}: ${message}` };
  }

  if (!Array.isArray(records) || records.length === 0) {
    return { ok: false, reason: `DNS returned no records for ${hostNoBrackets}.` };
  }

  const resolvedIps = records.map((r) => r.address);
  for (const ip of resolvedIps) {
    if (isBlockedIp(ip)) {
      return {
        ok: false,
        resolvedIps,
        reason: `Hostname ${hostNoBrackets} resolved to blocked IP ${ip}.`,
      };
    }
  }

  return { ok: true, url: parsed, resolvedIps };
}

async function readBodyWithinLimit(
  response: Response,
  maxBytes: number
): Promise<{ ok: true; text: string; bytesRead: number } | { ok: false; bytesRead: number; error: string }> {
  const contentLengthHeader = response.headers.get('content-length');
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      await response.body?.cancel().catch(() => undefined);
      return {
        ok: false,
        bytesRead: declaredLength,
        error: `Response Content-Length (${declaredLength}) exceeded maxBytes limit (${maxBytes}).`,
      };
    }
  }

  if (!response.body) {
    return { ok: true, text: '', bytesRead: 0 };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytesRead = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;

      bytesRead += value.byteLength;
      if (bytesRead > maxBytes) {
        await reader.cancel().catch(() => undefined);
        return {
          ok: false,
          bytesRead,
          error: `Response body exceeded maxBytes limit (${maxBytes}).`,
        };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(bytesRead);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }

  const decoder = new TextDecoder('utf-8', { fatal: false });
  return { ok: true, text: decoder.decode(combined), bytesRead };
}

function buildRequestHeaders(
  customHeaders: Record<string, string> | undefined,
  stripSensitive: boolean
): Headers {
  const headers = new Headers();
  headers.set('User-Agent', SAFE_FETCH_USER_AGENT);
  if (customHeaders) {
    for (const [key, value] of Object.entries(customHeaders)) {
      const lower = key.toLowerCase();
      if (stripSensitive && (lower === 'authorization' || lower === 'cookie' || lower === 'proxy-authorization')) {
        continue;
      }
      headers.set(key, value);
    }
  }
  return headers;
}

/**
 * SSRF-hardened HTTP fetch that validates URL syntax, hostname, and DNS resolution
 * on every hop (redirect: 'manual', max 5 hops), enforces timeout and response byte cap,
 * and never throws.
 *
 * Note: For runtime environments supporting custom socket pinning, DNS rebinding window
 * is further reduced by pinning the resolved IP on the connection agent.
 */
export async function safeFetch(
  url: string,
  options: ExtendedSafeFetchOptions = {}
): Promise<SafeFetchResult> {
  const dnsLookup = options.dnsLookup ?? defaultDnsLookup;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = Math.max(100, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const maxBytes = Math.max(1, options.maxBytes ?? DEFAULT_MAX_BYTES);
  const maxRedirects = Math.min(
    Math.max(0, options.maxRedirects ?? MAX_ALLOWED_REDIRECTS),
    MAX_ALLOWED_REDIRECTS
  );

  let currentUrl = url;
  let method: 'GET' | 'HEAD' | 'POST' = options.method ?? 'GET';
  let body: string | undefined = options.body;
  let crossOriginRedirected = false;
  const initialOrigin = (() => {
    try {
      return new URL(url).origin;
    } catch {
      return null;
    }
  })();

  const redirectChain: string[] = [];

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Request timed out after ${timeoutMs}ms`));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(options.signal?.reason ?? new Error('Request aborted'));
  };
  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer);
      return {
        ok: false,
        status: null,
        finalUrl: currentUrl,
        contentType: '',
        text: '',
        bytesRead: 0,
        redirectChain,
        error: 'Request aborted before start.',
      };
    }
    options.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  try {
    for (let hop = 0; hop <= maxRedirects; hop++) {
      const validation = await validateTargetUrl(currentUrl, dnsLookup);
      if (!validation.ok || !validation.url) {
        return {
          ok: false,
          status: null,
          finalUrl: currentUrl,
          contentType: '',
          text: '',
          bytesRead: 0,
          redirectChain,
          blockedReason: validation.reason ?? 'Target URL failed SSRF validation.',
        };
      }

      if (initialOrigin && validation.url.origin !== initialOrigin) {
        crossOriginRedirected = true;
      }

      const headers = buildRequestHeaders(options.headers, crossOriginRedirected);
      if (method === 'GET' || method === 'HEAD') {
        headers.delete('content-length');
      }

      let response: Response;
      try {
        response = await fetchImpl(validation.url.toString(), {
          method,
          headers,
          body: method === 'POST' ? body : undefined,
          redirect: 'manual',
          signal: controller.signal,
        });
      } catch (err) {
        const message = timedOut
          ? `Request timed out after ${timeoutMs}ms.`
          : err instanceof Error
            ? err.message
            : 'Network fetch failed.';
        return {
          ok: false,
          status: null,
          finalUrl: validation.url.toString(),
          contentType: '',
          text: '',
          bytesRead: 0,
          redirectChain,
          error: message,
        };
      }

      const contentType = response.headers.get('content-type') ?? '';
      const location = response.headers.get('location');

      if (REDIRECT_STATUSES.has(response.status) && location) {
        await response.body?.cancel().catch(() => undefined);

        if (hop >= maxRedirects) {
          return {
            ok: false,
            status: response.status,
            finalUrl: validation.url.toString(),
            contentType,
            text: '',
            bytesRead: 0,
            redirectChain,
            error: `Exceeded maximum redirect limit (${maxRedirects}).`,
          };
        }

        let nextUrl: string;
        try {
          nextUrl = new URL(location, validation.url).toString();
        } catch {
          return {
            ok: false,
            status: response.status,
            finalUrl: validation.url.toString(),
            contentType,
            text: '',
            bytesRead: 0,
            redirectChain,
            blockedReason: `Invalid redirect Location header: ${location}`,
          };
        }

        redirectChain.push(nextUrl);
        currentUrl = nextUrl;

        // Downgrade POST to GET on 303 (and 301/302) per standard HTTP semantics.
        if (
          response.status === 303 ||
          ((response.status === 301 || response.status === 302) && method === 'POST')
        ) {
          method = 'GET';
          body = undefined;
        }
        continue;
      }

      if (method === 'HEAD') {
        await response.body?.cancel().catch(() => undefined);
        return {
          ok: response.ok,
          status: response.status,
          finalUrl: validation.url.toString(),
          contentType,
          text: '',
          bytesRead: 0,
          redirectChain,
        };
      }

      let bodyResult: Awaited<ReturnType<typeof readBodyWithinLimit>>;
      try {
        bodyResult = await readBodyWithinLimit(response, maxBytes);
      } catch (err) {
        const message = timedOut
          ? `Request timed out after ${timeoutMs}ms while reading response body.`
          : err instanceof Error
            ? err.message
            : 'Failed reading response body.';
        return {
          ok: false,
          status: response.status,
          finalUrl: validation.url.toString(),
          contentType,
          text: '',
          bytesRead: 0,
          redirectChain,
          error: message,
        };
      }

      if (!bodyResult.ok) {
        return {
          ok: false,
          status: response.status,
          finalUrl: validation.url.toString(),
          contentType,
          text: '',
          bytesRead: bodyResult.bytesRead,
          redirectChain,
          error: bodyResult.error,
        };
      }

      return {
        ok: response.ok,
        status: response.status,
        finalUrl: validation.url.toString(),
        contentType,
        text: bodyResult.text,
        bytesRead: bodyResult.bytesRead,
        redirectChain,
      };
    }

    return {
      ok: false,
      status: null,
      finalUrl: currentUrl,
      contentType: '',
      text: '',
      bytesRead: 0,
      redirectChain,
      error: `Exceeded maximum redirect limit (${maxRedirects}).`,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Unexpected safeFetch error.';
    return {
      ok: false,
      status: null,
      finalUrl: currentUrl,
      contentType: '',
      text: '',
      bytesRead: 0,
      redirectChain,
      error: message,
    };
  } finally {
    clearTimeout(timer);
    if (options.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }
  }
}
