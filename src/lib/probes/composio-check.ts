import type { ComposioCheckResult, SafeFetchFn, SafeFetchOptions, SafeFetchResult } from '../interfaces';
import type { EvidenceItem, ManagedAuthCheck, ProbeRecord } from '../schema';
import { redactSecrets } from '../security/redact';
import { safeFetch } from '../security/ssrf';

export const COMPOSIO_MANAGED_AUTH_DOCS_URL = 'https://docs.composio.dev/toolkits/managed-auth';
export const COMPOSIO_API_V3_TOOLKITS_URL = 'https://backend.composio.dev/api/v3.1/toolkits';

const GENERAL_PROS = [
  'Faster initial time to ship when Composio exposes a pre-registered OAuth app for this toolkit.',
  'May defer provider review, demo video, and security assessment work during prototyping.',
];

const GENERAL_CONS = [
  'End users may see Composio branding on the consent screen instead of your own product identity.',
  'Scopes, rate limits, and availability are bounded by what the managed OAuth app requests and maintains.',
  'Introduces a third-party vendor trust, uptime, and data-subprocessor dependency.',
];

const GENERAL_TRADEOFFS = [
  'Trade-off: speed to ship vs. shared verification, consent-screen branding, scope flexibility, and vendor trust.',
  'Teams commonly prototype on a Managed OAuth App, then register their own Provider OAuth App once branding, custom scopes, or enterprise compliance require it.',
];

function sanitizeSlug(slug: string): string {
  return slug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
}

function getComposioApiKey(): string {
  return process.env.COMPOSIO_API_KEY?.trim() || '';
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
      error: 'Composio API check aborted before request.',
    };
  }
  if (fetchFn) {
    return fetchFn(url, options);
  }
  return safeFetch(url, { ...options, signal });
}

interface ComposioToolkitPayload {
  slug?: unknown;
  name?: unknown;
  composio_managed_auth_schemes?: unknown;
  composioManagedAuthSchemes?: unknown;
}

function buildUnknownResult(params: {
  appName: string;
  safeSlug: string;
  apiUrl: string;
  checkedAt: string;
  reason: string;
  statusCode: number | null;
  latencyMs: number | null;
}): ComposioCheckResult {
  const { appName, safeSlug, apiUrl, checkedAt, reason, statusCode, latencyMs } = params;
  const howToVerify = `Set COMPOSIO_API_KEY on the server to query ${apiUrl} (field: composio_managed_auth_schemes), or verify manually inside the Composio dashboard and ${COMPOSIO_MANAGED_AUTH_DOCS_URL}.`;
  const note = `Managed-auth availability for ${appName} is Unknown (${reason}).`;
  const evidenceId = `ev-composio-${safeSlug || 'app'}`;

  const probe: ProbeRecord = {
    probeType: 'composio_docs',
    method: 'GET',
    url: apiUrl,
    requestSummary: `GET ${apiUrl} (x-api-key server header)`,
    statusCode,
    responseSummary: redactSecrets(note).slice(0, 300),
    findings: {
      status: 'unknown',
      source: 'composio_api_v3.1',
      slugRequested: safeSlug || null,
      reason: redactSecrets(reason).slice(0, 200),
    },
    latencyMs,
    testedAt: checkedAt,
    ok: false,
  };

  const evidence: EvidenceItem[] = [
    {
      id: evidenceId,
      tag: 'UNKNOWN',
      claim: `Composio managed-auth availability for ${appName} is unknown: ${note}`,
      excerpt: null,
      sourceUrl: COMPOSIO_MANAGED_AUTH_DOCS_URL,
      sourceTitle: 'Composio Managed Auth API v3.1',
      retrievedAt: checkedAt,
      probe,
      reasoning: null,
      howToVerify,
    },
  ];

  const check: ManagedAuthCheck = {
    provider: 'composio',
    status: 'unknown',
    docsUrl: COMPOSIO_MANAGED_AUTH_DOCS_URL,
    toolkitSlug: null,
    managedAuthNote: note,
    pros: GENERAL_PROS,
    cons: GENERAL_CONS,
    tradeoffs: GENERAL_TRADEOFFS,
    claimIds: [evidenceId],
    checkedAt,
  };

  return { check, evidence, probe };
}

/**
 * Checks Composio managed OAuth availability via the authoritative API v3.1 endpoint
 * (`GET https://backend.composio.dev/api/v3.1/toolkits/{slug}`) inspecting
 * `composio_managed_auth_schemes`.
 *
 * Returns `status: 'unknown'` (`tag: 'UNKNOWN'`) whenever COMPOSIO_API_KEY is unset,
 * the API call fails, the returned slug does not match exactly, or the managed auth
 * field is missing. Never scrapes client-rendered docs HTML to claim availability.
 */
export async function checkComposio(
  appName: string,
  slug: string,
  signal?: AbortSignal,
  fetchFn?: SafeFetchFn
): Promise<ComposioCheckResult> {
  const checkedAt = new Date().toISOString();
  const safeSlug = sanitizeSlug(slug).replace(/-/g, '_');
  const apiUrl = safeSlug
    ? `${COMPOSIO_API_V3_TOOLKITS_URL}/${safeSlug}`
    : COMPOSIO_API_V3_TOOLKITS_URL;

  if (!safeSlug) {
    return buildUnknownResult({
      appName,
      safeSlug: '',
      apiUrl,
      checkedAt,
      reason: 'no valid toolkit slug provided',
      statusCode: null,
      latencyMs: null,
    });
  }

  const apiKey = getComposioApiKey();
  if (!apiKey) {
    return buildUnknownResult({
      appName,
      safeSlug,
      apiUrl,
      checkedAt,
      reason: 'COMPOSIO_API_KEY is not configured on the server',
      statusCode: null,
      latencyMs: null,
    });
  }
  if (!apiKey.startsWith('ak_')) {
    return buildUnknownResult({
      appName,
      safeSlug,
      apiUrl,
      checkedAt,
      reason: 'COMPOSIO_API_KEY is not a Platform project key (expected ak_ prefix)',
      statusCode: null,
      latencyMs: null,
    });
  }

  const startedAt = Date.now();
  const res = await runFetch(
    apiUrl,
    {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'x-api-key': apiKey,
      },
      timeoutMs: 6_000,
      maxBytes: 128 * 1024,
      maxRedirects: 3,
    },
    signal,
    fetchFn
  );
  const latencyMs = Date.now() - startedAt;

  if (!res.ok) {
    const reason = res.error
      ? redactSecrets(res.error)
      : `Composio API returned HTTP ${res.status ?? 'error'}`;
    return buildUnknownResult({
      appName,
      safeSlug,
      apiUrl,
      checkedAt,
      reason,
      statusCode: res.status,
      latencyMs,
    });
  }

  let payload: ComposioToolkitPayload;
  try {
    payload = JSON.parse(res.text) as ComposioToolkitPayload;
  } catch {
    return buildUnknownResult({
      appName,
      safeSlug,
      apiUrl,
      checkedAt,
      reason: 'Composio API response was not valid JSON',
      statusCode: res.status,
      latencyMs,
    });
  }

  const returnedSlug =
    typeof payload?.slug === 'string' ? sanitizeSlug(payload.slug).replace(/-/g, '_') : null;

  if (!returnedSlug || returnedSlug !== safeSlug) {
    return buildUnknownResult({
      appName,
      safeSlug,
      apiUrl,
      checkedAt,
      reason: `returned toolkit slug (${returnedSlug ?? 'missing'}) did not exactly match requested slug (${safeSlug})`,
      statusCode: res.status,
      latencyMs,
    });
  }

  const rawSchemes = Array.isArray(payload.composio_managed_auth_schemes)
    ? payload.composio_managed_auth_schemes
    : Array.isArray(payload.composioManagedAuthSchemes)
      ? payload.composioManagedAuthSchemes
      : null;

  if (rawSchemes === null) {
    return buildUnknownResult({
      appName,
      safeSlug,
      apiUrl,
      checkedAt,
      reason: 'API response omitted composio_managed_auth_schemes',
      statusCode: res.status,
      latencyMs,
    });
  }

  const schemes = rawSchemes
    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
    .map((s) => s.trim().toUpperCase());

  const oauthSchemes = schemes.filter((s) => s === 'OAUTH2' || s === 'OAUTH1' || s === 'OAUTH');
  const evidenceId = `ev-composio-${safeSlug}`;

  let status: ManagedAuthCheck['status'];
  let managedAuthNote: string;
  if (oauthSchemes.length > 0) {
    status = 'available';
    managedAuthNote = `Composio API v3.1 confirmed composio_managed_auth_schemes=[${schemes.join(', ')}] for exact toolkit slug "${returnedSlug}". Verify current scopes, branding, and rate limits before production use.`;
  } else {
    status = 'not_available';
    managedAuthNote =
      schemes.length > 0
        ? `Composio API v3.1 returned composio_managed_auth_schemes=[${schemes.join(', ')}] for "${returnedSlug}", with no managed OAuth scheme.`
        : `Composio API v3.1 returned an empty composio_managed_auth_schemes list for "${returnedSlug}"; no Composio-managed OAuth app is listed.`;
  }

  const probe: ProbeRecord = {
    probeType: 'composio_docs',
    method: 'GET',
    url: apiUrl,
    requestSummary: `GET ${apiUrl} (x-api-key server header)`,
    statusCode: res.status,
    responseSummary: managedAuthNote.slice(0, 300),
    findings: {
      status,
      source: 'composio_api_v3.1',
      toolkitSlug: returnedSlug,
      composioManagedAuthSchemes: schemes,
    },
    latencyMs,
    testedAt: checkedAt,
    ok: true,
  };

  const evidence: EvidenceItem[] = [
    {
      id: evidenceId,
      tag: 'TESTED',
      claim: `Composio API v3.1 check for ${appName} (${returnedSlug}) returned "${status}": ${managedAuthNote}`,
      excerpt: JSON.stringify({ slug: returnedSlug, composio_managed_auth_schemes: schemes }),
      sourceUrl: apiUrl,
      sourceTitle: 'Composio Managed Auth API v3.1',
      retrievedAt: checkedAt,
      probe,
      reasoning: null,
      howToVerify: null,
    },
  ];

  const check: ManagedAuthCheck = {
    provider: 'composio',
    status,
    docsUrl: COMPOSIO_MANAGED_AUTH_DOCS_URL,
    toolkitSlug: returnedSlug,
    managedAuthNote,
    pros: GENERAL_PROS,
    cons: GENERAL_CONS,
    tradeoffs: GENERAL_TRADEOFFS,
    claimIds: [evidenceId],
    checkedAt,
  };

  return { check, evidence, probe };
}
