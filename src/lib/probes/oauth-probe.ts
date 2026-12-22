import type { OAuthProbeOutput, SafeFetchFn, SafeFetchOptions, SafeFetchResult } from '../interfaces';
import type { EvidenceItem, ProbeRecord, ResolveResult } from '../schema';
import { safeFetch } from '../security/ssrf';

const DUMMY_CLIENT_ID = 'oauth-readiness-probe-invalid';
const DUMMY_REDIRECT_URI = 'https://invalid.example.test/callback';
const DUMMY_STATE = 'oauth-readiness-probe';
const MAX_DOMAINS = 2;

const LOGIN_PATH_PATTERNS = [
  /\/login\b/i,
  /\/signin\b/i,
  /\/sign-in\b/i,
  /\/sign_in\b/i,
  /\/sso\b/i,
  /\/servicelogin\b/i,
  /\/session\/new\b/i,
  /\/account\/login\b/i,
  /\/auth\/login\b/i,
  /\/oauth2?\/auth/i,
];

const LOGIN_HOST_PREFIXES = ['accounts.', 'login.', 'signin.', 'sso.', 'auth.', 'id.'];

const PASSWORD_INPUT_REGEX = /<input\b[^>]*\btype\s*=\s*["']?password["']?[^>]*>/i;
const WALL_TEXT_PATTERNS = [
  /sign\s+in\s+to\s+(?:continue|access|manage)/i,
  /log\s+in\s+to\s+(?:continue|access|manage)/i,
  /enter\s+your\s+password/i,
  /verify\s+you\s+are\s+human/i,
  /just\s+a\s+moment\.\.\./i,
  /access\s+denied/i,
];

function sanitizeSnippet(input: string, maxLen = 220): string {
  return input
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function normalizeDomain(raw: string): string | null {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
    .replace(/\.+$/, '');
  if (!cleaned || !/^[a-z0-9.-]+$/.test(cleaned) || !cleaned.includes('.')) {
    return null;
  }
  return cleaned;
}

function asHttpUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function stripHtmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isLoginUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (LOGIN_HOST_PREFIXES.some((prefix) => host.startsWith(prefix))) {
      return true;
    }
    const target = `${parsed.pathname}${parsed.search}`;
    return LOGIN_PATH_PATTERNS.some((re) => re.test(target));
  } catch {
    return false;
  }
}

async function runFetch(
  url: string,
  options: SafeFetchOptions,
  signal: AbortSignal | undefined,
  fetchFn: SafeFetchFn | undefined
): Promise<SafeFetchResult> {
  if (signal?.aborted) {
    return {
      ok: false,
      status: null,
      finalUrl: url,
      contentType: '',
      text: '',
      bytesRead: 0,
      redirectChain: [],
      error: 'Probe aborted before request.',
    };
  }
  if (fetchFn) {
    return fetchFn(url, options);
  }
  return safeFetch(url, { ...options, signal });
}

interface ParsedDiscovery {
  issuer: string | null;
  authorizationEndpoint: string | null;
  tokenEndpoint: string | null;
  registrationEndpoint: string | null;
  codeChallengeMethods: string[] | null;
  supportsPkceS256: boolean | null;
  summary: string;
  excerpt: string;
}

function parseDiscoveryJson(rawText: string): ParsedDiscovery | null {
  const trimmed = rawText.trim();
  if (!trimmed.startsWith('{')) return null;

  let json: unknown;
  try {
    json = JSON.parse(trimmed);
  } catch {
    return null;
  }

  if (!json || typeof json !== 'object' || Array.isArray(json)) return null;
  const obj = json as Record<string, unknown>;

  const issuer = asHttpUrl(obj.issuer);
  const authorizationEndpoint = asHttpUrl(obj.authorization_endpoint);
  const tokenEndpoint = asHttpUrl(obj.token_endpoint);
  const registrationEndpoint = asHttpUrl(obj.registration_endpoint);

  // Require at least one recognizable OAuth/OIDC discovery field.
  if (!issuer && !authorizationEndpoint && !tokenEndpoint && !registrationEndpoint) {
    return null;
  }

  let codeChallengeMethods: string[] | null = null;
  let supportsPkceS256: boolean | null = null;
  if (Array.isArray(obj.code_challenge_methods_supported)) {
    const methods = obj.code_challenge_methods_supported
      .filter((v): v is string => typeof v === 'string')
      .map((v) => v.trim())
      .filter(Boolean);
    if (methods.length > 0) {
      codeChallengeMethods = methods;
      supportsPkceS256 = methods.some((m) => m.toUpperCase() === 'S256');
    }
  }

  const excerptObj: Record<string, unknown> = {};
  if (issuer) excerptObj.issuer = issuer;
  if (authorizationEndpoint) excerptObj.authorization_endpoint = authorizationEndpoint;
  if (tokenEndpoint) excerptObj.token_endpoint = tokenEndpoint;
  if (registrationEndpoint) excerptObj.registration_endpoint = registrationEndpoint;
  if (codeChallengeMethods) excerptObj.code_challenge_methods_supported = codeChallengeMethods;

  const parts: string[] = [];
  if (issuer) parts.push(`issuer=${issuer}`);
  if (authorizationEndpoint) parts.push('authorization_endpoint found');
  if (tokenEndpoint) parts.push('token_endpoint found');
  if (registrationEndpoint) parts.push('registration_endpoint (DCR) advertised');
  else parts.push('no registration_endpoint advertised');
  if (supportsPkceS256 === true) parts.push('PKCE S256 advertised');
  else if (supportsPkceS256 === false) parts.push('PKCE S256 not in code_challenge_methods_supported');

  return {
    issuer,
    authorizationEndpoint,
    tokenEndpoint,
    registrationEndpoint,
    codeChallengeMethods,
    supportsPkceS256,
    summary: parts.join('; '),
    excerpt: sanitizeSnippet(JSON.stringify(excerptObj), 420),
  };
}

/**
 * Performs strictly read-only OAuth/OIDC discovery, dummy-client endpoint liveness checks,
 * and developer portal login/approval wall checks via safeFetch.
 * Never registers clients, never authenticates, never submits forms, and never uses real credentials.
 */
export async function probeOAuth(
  resolved: ResolveResult,
  signal?: AbortSignal,
  fetchFn?: SafeFetchFn
): Promise<OAuthProbeOutput> {
  const probes: ProbeRecord[] = [];
  const evidence: EvidenceItem[] = [];
  let evCounter = 0;

  const nextEvidenceId = (kind: string) => {
    evCounter += 1;
    return `ev-probe-${resolved.slug}-${kind}-${evCounter}`;
  };

  let supportsPkce: boolean | null = null;
  let supportsDcr: boolean | null = null;
  let authorizationEndpoint: string | null = null;
  let tokenEndpoint: string | null = null;
  let issuer: string | null = null;
  let portalWallDetected: boolean | null = null;
  let portalWallNote: string | null = null;

  // 1. Collect up to 2 unique official domains.
  const domains: string[] = [];
  for (const candidate of resolved.officialDomains) {
    const normalized = normalizeDomain(candidate);
    if (normalized && !domains.includes(normalized)) {
      domains.push(normalized);
      if (domains.length >= MAX_DOMAINS) break;
    }
  }

  // 2. Probe OAuth 2.0 & OIDC well-known discovery documents.
  for (const domain of domains) {
    if (signal?.aborted) break;

    const endpoints: Array<{ url: string; probeType: 'well_known_oauth' | 'well_known_oidc'; label: string }> = [
      {
        url: `https://${domain}/.well-known/oauth-authorization-server`,
        probeType: 'well_known_oauth',
        label: 'OAuth 2.0 Authorization Server Metadata (RFC 8414)',
      },
      {
        url: `https://${domain}/.well-known/openid-configuration`,
        probeType: 'well_known_oidc',
        label: 'OpenID Connect Discovery Metadata',
      },
    ];

    for (const ep of endpoints) {
      if (signal?.aborted) break;
      const testedAt = new Date().toISOString();
      const res = await runFetch(
        ep.url,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
          timeoutMs: 6_000,
          maxBytes: 128 * 1024,
          maxRedirects: 5,
        },
        signal,
        fetchFn
      );

      const parsed = res.ok ? parseDiscoveryJson(res.text) : null;
      let responseSummary: string;

      if (res.blockedReason) {
        responseSummary = `Blocked by SSRF guard: ${sanitizeSnippet(res.blockedReason, 160)}`;
      } else if (res.error) {
        responseSummary = `Request failed: ${sanitizeSnippet(res.error, 160)}`;
      } else if (parsed) {
        responseSummary = `Valid JSON discovery document (${parsed.summary}).`;
      } else if (res.status === 404) {
        responseSummary = 'HTTP 404 — no discovery document published at this well-known path.';
      } else if (res.ok) {
        responseSummary = `HTTP ${res.status} (${res.contentType || 'unknown content-type'}) — response was not valid OAuth/OIDC discovery JSON.`;
      } else {
        responseSummary = `HTTP ${res.status ?? 'none'} — discovery metadata not returned.`;
      }

      const probe: ProbeRecord = {
        probeType: ep.probeType,
        method: 'GET',
        url: ep.url,
        requestSummary: `GET ${ep.url} (Accept: application/json)`,
        statusCode: res.status,
        responseSummary,
        findings: parsed
          ? {
              issuer: parsed.issuer,
              authorization_endpoint: parsed.authorizationEndpoint,
              token_endpoint: parsed.tokenEndpoint,
              registration_endpoint: parsed.registrationEndpoint,
              code_challenge_methods_supported: parsed.codeChallengeMethods,
            }
          : undefined,
        testedAt,
        ok: Boolean(parsed),
      };
      probes.push(probe);

      if (parsed) {
        if (!issuer && parsed.issuer) issuer = parsed.issuer;
        if (!authorizationEndpoint && parsed.authorizationEndpoint) {
          authorizationEndpoint = parsed.authorizationEndpoint;
        }
        if (!tokenEndpoint && parsed.tokenEndpoint) {
          tokenEndpoint = parsed.tokenEndpoint;
        }
        if (parsed.registrationEndpoint) {
          supportsDcr = true;
        }
        if (parsed.supportsPkceS256 === true) {
          supportsPkce = true;
        } else if (supportsPkce === null && parsed.supportsPkceS256 === false) {
          supportsPkce = false;
        }

        evidence.push({
          id: nextEvidenceId(ep.probeType),
          tag: 'TESTED',
          claim: `${resolved.canonicalName} serves valid ${ep.label} at ${ep.url}: ${parsed.summary}.`,
          excerpt: parsed.excerpt,
          sourceUrl: res.finalUrl || ep.url,
          sourceTitle: ep.label,
          retrievedAt: testedAt,
          probe,
          reasoning: null,
          howToVerify: null,
        });
      }
    }
  }

  // 3. Read-only authorization endpoint liveness check using clearly dummy client_id.
  if (authorizationEndpoint && !signal?.aborted) {
    const testedAt = new Date().toISOString();
    let probeUrl = authorizationEndpoint;
    try {
      const u = new URL(authorizationEndpoint);
      u.searchParams.set('response_type', 'code');
      u.searchParams.set('client_id', DUMMY_CLIENT_ID);
      u.searchParams.set('redirect_uri', DUMMY_REDIRECT_URI);
      u.searchParams.set('state', DUMMY_STATE);
      probeUrl = u.toString();
    } catch {
      probeUrl = authorizationEndpoint;
    }

    const res = await runFetch(
      probeUrl,
      {
        method: 'GET',
        headers: { Accept: 'application/json, text/html;q=0.8' },
        timeoutMs: 6_000,
        maxBytes: 64 * 1024,
        maxRedirects: 0,
      },
      signal,
      fetchFn
    );

    const expectedStatuses = new Set([301, 302, 303, 307, 308, 400, 401, 403]);
    const isLive = res.status !== null && (expectedStatuses.has(res.status) || res.status === 200);
    let responseSummary: string;
    if (res.blockedReason) {
      responseSummary = `Blocked by SSRF guard: ${sanitizeSnippet(res.blockedReason, 160)}`;
    } else if (res.status !== null && expectedStatuses.has(res.status)) {
      responseSummary = `Endpoint responded HTTP ${res.status} to dummy client_id probe (expected OAuth rejection/redirect).`;
    } else if (res.error) {
      responseSummary = `Request failed: ${sanitizeSnippet(res.error, 160)}`;
    } else {
      responseSummary = `Endpoint responded HTTP ${res.status ?? 'none'} (${res.contentType || 'unknown content-type'}).`;
    }

    const probe: ProbeRecord = {
      probeType: 'auth_endpoint',
      method: 'GET',
      url: authorizationEndpoint,
      requestSummary: `GET ${authorizationEndpoint}?response_type=code&client_id=${DUMMY_CLIENT_ID}&redirect_uri=${DUMMY_REDIRECT_URI}`,
      statusCode: res.status,
      responseSummary,
      findings: {
        dummyClientId: DUMMY_CLIENT_ID,
        endpointLive: isLive,
        expectedOAuthResponse: res.status !== null && expectedStatuses.has(res.status),
      },
      testedAt,
      ok: Boolean(res.status !== null && !res.blockedReason && (expectedStatuses.has(res.status) || res.ok)),
    };
    probes.push(probe);

    if (res.status !== null && !res.blockedReason) {
      evidence.push({
        id: nextEvidenceId('auth'),
        tag: 'TESTED',
        claim: `Authorization endpoint (${authorizationEndpoint}) is reachable and returned HTTP ${res.status} to a read-only dummy client_id probe.`,
        excerpt: sanitizeSnippet(responseSummary, 220),
        sourceUrl: authorizationEndpoint,
        sourceTitle: 'Authorization Endpoint Liveness Probe',
        retrievedAt: testedAt,
        probe,
        reasoning: null,
        howToVerify: null,
      });
    }
  }

  // 4. Read-only token endpoint liveness check using clearly invalid dummy code/client_id.
  if (tokenEndpoint && !signal?.aborted) {
    const testedAt = new Date().toISOString();
    const dummyBody = `grant_type=authorization_code&code=invalid&client_id=${DUMMY_CLIENT_ID}&redirect_uri=${encodeURIComponent(DUMMY_REDIRECT_URI)}`;

    const res = await runFetch(
      tokenEndpoint,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded',
          Accept: 'application/json',
        },
        body: dummyBody,
        timeoutMs: 6_000,
        maxBytes: 64 * 1024,
        maxRedirects: 0,
      },
      signal,
      fetchFn
    );

    let oauthErrorCode: string | null = null;
    if (res.text.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(res.text) as Record<string, unknown>;
        if (typeof parsed.error === 'string') {
          oauthErrorCode = sanitizeSnippet(parsed.error, 60);
        }
      } catch {
        // Ignore malformed non-JSON body.
      }
    }

    const expectedReject = res.status !== null && [400, 401, 403, 405].includes(res.status);
    let responseSummary: string;
    if (res.blockedReason) {
      responseSummary = `Blocked by SSRF guard: ${sanitizeSnippet(res.blockedReason, 160)}`;
    } else if (expectedReject) {
      responseSummary = oauthErrorCode
        ? `Token endpoint returned HTTP ${res.status} with OAuth JSON error "${oauthErrorCode}" for dummy credentials.`
        : `Token endpoint rejected dummy grant cleanly with HTTP ${res.status}.`;
    } else if (res.error) {
      responseSummary = `Request failed: ${sanitizeSnippet(res.error, 160)}`;
    } else {
      responseSummary = `Token endpoint responded HTTP ${res.status ?? 'none'} (${res.contentType || 'unknown content-type'}).`;
    }

    const probe: ProbeRecord = {
      probeType: 'token_endpoint',
      method: 'POST',
      url: tokenEndpoint,
      requestSummary: `POST ${tokenEndpoint} (grant_type=authorization_code&code=invalid&client_id=${DUMMY_CLIENT_ID})`,
      statusCode: res.status,
      responseSummary,
      findings: {
        dummyClientId: DUMMY_CLIENT_ID,
        oauthErrorCode,
        expectedRejection: expectedReject,
      },
      testedAt,
      ok: Boolean(expectedReject && !res.blockedReason),
    };
    probes.push(probe);

    if (expectedReject && !res.blockedReason) {
      evidence.push({
        id: nextEvidenceId('token'),
        tag: 'TESTED',
        claim: `Token endpoint (${tokenEndpoint}) responded HTTP ${res.status}${oauthErrorCode ? ` (error: ${oauthErrorCode})` : ''} to a read-only invalid grant probe.`,
        excerpt: oauthErrorCode
          ? `{"error":"${oauthErrorCode}"}`
          : sanitizeSnippet(responseSummary, 220),
        sourceUrl: tokenEndpoint,
        sourceTitle: 'Token Endpoint Liveness Probe',
        retrievedAt: testedAt,
        probe,
        reasoning: null,
        howToVerify: null,
      });
    }
  }

  // 5. Probe developer portal URL to detect login / approval walls.
  const portalUrl = resolved.developerPortalUrl ? asHttpUrl(resolved.developerPortalUrl) : null;
  if (portalUrl && !signal?.aborted) {
    const testedAt = new Date().toISOString();
    const res = await runFetch(
      portalUrl,
      {
        method: 'GET',
        headers: { Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5' },
        timeoutMs: 6_000,
        maxBytes: 256 * 1024,
        maxRedirects: 5,
      },
      signal,
      fetchFn
    );

    let responseSummary: string;
    let probeOk = false;

    if (res.blockedReason) {
      portalWallDetected = null;
      portalWallNote = `Developer portal probe blocked by SSRF guard: ${sanitizeSnippet(res.blockedReason, 160)}`;
      responseSummary = portalWallNote;
    } else if (res.status === null) {
      portalWallDetected = null;
      portalWallNote = `Could not reach developer portal (${sanitizeSnippet(res.error ?? 'network error', 140)}).`;
      responseSummary = portalWallNote;
    } else {
      const redirectedToLogin =
        isLoginUrl(res.finalUrl) || res.redirectChain.some((hop) => isLoginUrl(hop));
      const isAuthStatus = res.status === 401 || res.status === 403;
      const isHtml = res.contentType.toLowerCase().includes('html') || res.text.trimStart().startsWith('<');
      const hasPasswordField = isHtml && PASSWORD_INPUT_REGEX.test(res.text);
      const plainText = isHtml ? stripHtmlToText(res.text) : res.text;
      const matchedWallText = isHtml && WALL_TEXT_PATTERNS.some((re) => re.test(plainText));

      if (isAuthStatus) {
        portalWallDetected = true;
        portalWallNote = `Portal returned HTTP ${res.status}, indicating authentication or access restriction.`;
        probeOk = true;
      } else if (redirectedToLogin) {
        portalWallDetected = true;
        portalWallNote = `Portal redirected to login/SSO URL (${sanitizeSnippet(res.finalUrl, 120)}).`;
        probeOk = true;
      } else if (hasPasswordField) {
        portalWallDetected = true;
        portalWallNote = 'Portal HTML contains a password sign-in form (login wall detected).';
        probeOk = true;
      } else if (matchedWallText && plainText.length < 4_000) {
        portalWallDetected = true;
        portalWallNote = 'Portal page displays a sign-in or access-denied gate.';
        probeOk = true;
      } else if (res.ok) {
        portalWallDetected = false;
        portalWallNote =
          plainText.length < 250
            ? 'Portal returned HTTP 200 without an obvious redirect/password wall, but content appears minimal (may be JS-rendered).'
            : 'Portal returned HTTP 200 without an obvious login redirect or password form.';
        probeOk = true;
      } else {
        portalWallDetected = null;
        portalWallNote = `Portal returned HTTP ${res.status}; unable to confirm whether a login wall exists.`;
      }
      responseSummary = portalWallNote;
    }

    const probe: ProbeRecord = {
      probeType: 'portal_wall',
      method: 'GET',
      url: portalUrl,
      requestSummary: `GET ${portalUrl} (read-only login/approval wall check)`,
      statusCode: res.status,
      responseSummary,
      findings: {
        portalWallDetected,
        finalUrl: res.finalUrl,
        redirectCount: res.redirectChain.length,
      },
      testedAt,
      ok: probeOk,
    };
    probes.push(probe);

    if (portalWallDetected !== null) {
      evidence.push({
        id: nextEvidenceId('portal'),
        tag: 'TESTED',
        claim:
          portalWallDetected
            ? `Developer portal (${portalUrl}) appears behind a login or access wall: ${portalWallNote}`
            : `Developer portal (${portalUrl}) responded publicly (HTTP ${res.status}) without an obvious login wall.`,
        excerpt: sanitizeSnippet(responseSummary, 220),
        sourceUrl: portalUrl,
        sourceTitle: 'Developer Portal Wall Check',
        retrievedAt: testedAt,
        probe,
        reasoning: null,
        howToVerify: portalWallDetected
          ? `Open ${portalUrl} in a browser to verify whether signup is self-serve or requires approval.`
          : null,
      });
    }
  }

  return {
    probes,
    evidence,
    supportsPkce,
    supportsDcr,
    authorizationEndpoint,
    tokenEndpoint,
    issuer,
    portalWallDetected,
    portalWallNote,
  };
}
