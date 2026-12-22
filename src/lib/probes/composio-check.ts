import type { ComposioCheckResult, SafeFetchFn, SafeFetchOptions, SafeFetchResult } from '../interfaces';
import type { EvidenceItem, ManagedAuthCheck, ProbeRecord } from '../schema';
import { safeFetch } from '../security/ssrf';

export const COMPOSIO_MANAGED_AUTH_DOCS_URL = 'https://docs.composio.dev/toolkits/managed-auth';

const GENERAL_PROS = [
  'Faster initial time to ship because you reuse a pre-registered/pre-verified OAuth app where supported.',
  'May bypass or defer provider review, demo video, and security assessment delays during prototyping or early launch.',
];

const GENERAL_CONS = [
  'End users may see Composio’s brand/consent screen rather than your own product identity.',
  'Scopes, rate limits, and availability are bounded by what the managed OAuth app requests and maintains.',
  'Introduces a third-party vendor trust, uptime, and data-subprocessor dependency.',
];

const GENERAL_TRADEOFFS = [
  'Trade-off: speed to ship vs. shared verification, consent-screen branding, scope flexibility, and vendor trust.',
  'Teams commonly start with a managed OAuth app to validate demand, then register their own Provider OAuth App once branding, custom scopes, or enterprise compliance require it.',
];

function sanitizeSlug(slug: string): string {
  return slug
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, '');
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractMainReadableText(html: string): { text: string; isJsShell: boolean } {
  const withoutNoise = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ');

  const mainMatch =
    withoutNoise.match(/<main\b[^>]*>([\s\S]*?)<\/main>/i) ??
    withoutNoise.match(/<article\b[^>]*>([\s\S]*?)<\/article>/i);

  const section = mainMatch ? mainMatch[1] : withoutNoise;
  const text = section
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();

  const isJsShell = text.length < 180 && /__next|id=["']root["']|id=["']__nuxt["']/i.test(html);
  return { text, isJsShell };
}

function containsWholeTerm(text: string, term: string): boolean {
  const trimmed = term.trim();
  if (trimmed.length < 2) return false;
  const pattern = new RegExp(`(?<![a-z0-9])${escapeRegex(trimmed)}(?![a-z0-9])`, 'i');
  return pattern.test(text);
}

function extractSnippetAround(text: string, term: string, radius = 90): string | null {
  const trimmed = term.trim();
  if (trimmed.length < 2) return null;
  const pattern = new RegExp(`(?<![a-z0-9])${escapeRegex(trimmed)}(?![a-z0-9])`, 'i');
  const match = pattern.exec(text);
  if (!match || match.index === undefined) return null;
  const start = Math.max(0, match.index - radius);
  const end = Math.min(text.length, match.index + match[0].length + radius);
  return text.slice(start, end).trim();
}

function isNotFoundContent(status: number | null, text: string): boolean {
  if (status === 404) return true;
  if (text.length < 600 && /\b(404|page not found|cannot be found)\b/i.test(text)) {
    return true;
  }
  return false;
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
      error: 'Composio check aborted before request.',
    };
  }
  if (fetchFn) {
    return fetchFn(url, options);
  }
  return safeFetch(url, { ...options, signal });
}

/**
 * Checks Composio managed-auth documentation and candidate toolkit documentation
 * using read-only safeFetch. Returns status: 'unknown' whenever docs are unreachable,
 * JS-only, 404 without definitive proof, or ambiguous: never invents support.
 */
export async function checkComposio(
  appName: string,
  slug: string,
  signal?: AbortSignal,
  fetchFn?: SafeFetchFn
): Promise<ComposioCheckResult> {
  const checkedAt = new Date().toISOString();
  const safeSlug = sanitizeSlug(slug);
  const toolkitUrl = safeSlug ? `https://docs.composio.dev/toolkits/${safeSlug}` : null;
  const howToVerify = `Check ${COMPOSIO_MANAGED_AUTH_DOCS_URL}${toolkitUrl ? ` and ${toolkitUrl}` : ''} (or search inside the Composio dashboard) to confirm current managed-auth availability and supported scopes.`;

  const managedRes = await runFetch(
    COMPOSIO_MANAGED_AUTH_DOCS_URL,
    {
      method: 'GET',
      headers: { Accept: 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.8' },
      timeoutMs: 6_000,
      maxBytes: 256 * 1024,
      maxRedirects: 5,
    },
    signal,
    fetchFn
  );

  const toolkitRes = toolkitUrl
    ? await runFetch(
        toolkitUrl,
        {
          method: 'GET',
          headers: { Accept: 'text/html,application/xhtml+xml;q=0.9,text/plain;q=0.8' },
          timeoutMs: 6_000,
          maxBytes: 256 * 1024,
          maxRedirects: 5,
        },
        signal,
        fetchFn
      )
    : null;

  const managedParsed = managedRes.ok ? extractMainReadableText(managedRes.text) : { text: '', isJsShell: false };
  const toolkitParsed =
    toolkitRes && toolkitRes.ok ? extractMainReadableText(toolkitRes.text) : { text: '', isJsShell: false };

  const searchTerms = [appName, safeSlug.replace(/[-_]+/g, ' '), safeSlug].filter(
    (t, i, arr) => t.trim().length >= 2 && arr.indexOf(t) === i
  );

  const matchedInManagedDocs =
    managedRes.ok && !managedParsed.isJsShell && !isNotFoundContent(managedRes.status, managedParsed.text)
      ? searchTerms.find((term) => containsWholeTerm(managedParsed.text, term)) ?? null
      : null;

  const toolkitExists = Boolean(
    toolkitRes &&
      toolkitRes.ok &&
      !toolkitParsed.isJsShell &&
      !isNotFoundContent(toolkitRes.status, toolkitParsed.text) &&
      searchTerms.some((term) => containsWholeTerm(toolkitParsed.text, term))
  );

  let status: ManagedAuthCheck['status'] = 'unknown';
  let managedAuthNote = '';
  let excerpt: string | null = null;
  let sourceUrl = toolkitUrl ?? COMPOSIO_MANAGED_AUTH_DOCS_URL;
  let probeStatus: number | null = toolkitRes?.status ?? managedRes.status;
  let probeOk = false;

  const negativeRegex =
    /(does\s+not\s+support\s+managed\s+auth|no\s+managed\s+auth|managed\s+auth\s+(?:is\s+)?not\s+(?:available|supported)|bring\s+your\s+own\s+(?:oauth|credentials)\s+only|only\s+supports?\s+api\s+key)/i;
  const limitRegex =
    /(limited\s+scopes|rate\s+limit|custom\s+auth\s+config|bring\s+your\s+own|own\s+oauth\s+app\s+for\s+production|beta|deprecated|restricted)/i;
  const managedMentionRegex = /managed\s+auth|composio[- ]managed|no\s+(?:custom\s+)?oauth\s+app\s+required/i;

  if (matchedInManagedDocs) {
    const snippet = extractSnippetAround(managedParsed.text, matchedInManagedDocs) ?? '';
    excerpt = snippet || null;
    sourceUrl = managedRes.finalUrl || COMPOSIO_MANAGED_AUTH_DOCS_URL;
    probeStatus = managedRes.status;
    probeOk = true;

    const hasSlackSplit =
      safeSlug === 'slack' &&
      toolkitExists &&
      /\bStandard\b/.test(toolkitParsed.text) &&
      /\bLegacy\b/.test(toolkitParsed.text);
    const slackNuance = hasSlackSplit
      ? ' Slack has two Composio managed apps: Standard (Slack-approved, higher rate limits, does not receive the four message triggers) vs. Legacy (not approved by Slack, lower rate limits, receives every Slack trigger).'
      : '';

    if (negativeRegex.test(snippet)) {
      status = 'not_available';
      managedAuthNote = `Composio managed-auth docs reference ${appName} with an explicit non-support note. Verify current status directly in the Composio dashboard.`;
    } else if (hasSlackSplit || limitRegex.test(snippet)) {
      status = 'available_with_limits';
      managedAuthNote = `${appName} appears in Composio's managed-auth documentation with caveats/limits mentioned nearby. Verify exact scopes and quotas before shipping.${slackNuance}`;
    } else {
      status = 'available';
      managedAuthNote = `${appName} appears in Composio's managed-auth documentation page. Still verify which specific scopes and production limits are covered.`;
    }
  } else if (toolkitExists && toolkitRes && toolkitUrl) {
    sourceUrl = toolkitRes.finalUrl || toolkitUrl;
    probeStatus = toolkitRes.status;
    probeOk = true;
    const matchedTerm = searchTerms.find((term) => containsWholeTerm(toolkitParsed.text, term)) ?? appName;

    if (negativeRegex.test(toolkitParsed.text)) {
      status = 'not_available';
      excerpt = extractSnippetAround(toolkitParsed.text, 'managed auth') ?? extractSnippetAround(toolkitParsed.text, matchedTerm);
      managedAuthNote = `Composio documents a toolkit page for ${appName}, and the page indicates managed auth is not supported (requires your own credentials/OAuth app).`;
    } else if (managedMentionRegex.test(toolkitParsed.text)) {
      excerpt = extractSnippetAround(toolkitParsed.text, 'managed auth') ?? extractSnippetAround(toolkitParsed.text, matchedTerm);
      // Surface Slack's official Standard vs Legacy managed-app split when present in fetched docs
      const hasSlackSplit =
        safeSlug === 'slack' &&
        /\bStandard\b/.test(toolkitParsed.text) &&
        /\bLegacy\b/.test(toolkitParsed.text);
      const slackNuance = hasSlackSplit
        ? ' Slack has two Composio managed apps: Standard (Slack-approved, higher rate limits, does not receive the four message triggers) vs. Legacy (not approved by Slack, lower rate limits, receives every Slack trigger).'
        : '';
      if (hasSlackSplit || limitRegex.test(toolkitParsed.text)) {
        status = 'available_with_limits';
        managedAuthNote = `Composio toolkit docs for ${appName} mention managed auth along with limitations or custom-config notes. Confirm exact scope coverage.${slackNuance}`;
      } else {
        status = 'available';
        managedAuthNote = `Composio toolkit docs for ${appName} mention managed auth support. Confirm current scopes and branding before relying on it in production.`;
      }
    } else {
      status = 'unknown';
      excerpt = extractSnippetAround(toolkitParsed.text, matchedTerm);
      managedAuthNote = `A Composio toolkit page was found for ${appName}, but it did not unambiguously confirm whether Composio-managed OAuth is available.`;
    }
  } else {
    status = 'unknown';
    const reasons: string[] = [];
    if (managedRes.blockedReason) reasons.push(`managed-auth docs blocked (${managedRes.blockedReason})`);
    else if (managedRes.error) reasons.push(`managed-auth docs error (${managedRes.error})`);
    else if (managedParsed.isJsShell) reasons.push('managed-auth docs appeared to be a JS-only shell');
    else if (!managedRes.ok) reasons.push(`managed-auth docs returned HTTP ${managedRes.status ?? 'none'}`);
    else reasons.push(`"${appName}" was not unambiguously listed in fetched managed-auth docs text`);

    if (toolkitRes) {
      if (toolkitRes.blockedReason) reasons.push(`toolkit URL blocked (${toolkitRes.blockedReason})`);
      else if (toolkitRes.error) reasons.push(`toolkit URL error (${toolkitRes.error})`);
      else if (toolkitParsed.isJsShell) reasons.push('toolkit URL appeared to be a JS-only shell');
      else if (isNotFoundContent(toolkitRes.status, toolkitParsed.text)) {
        reasons.push(`candidate toolkit URL returned 404/not-found`);
      } else if (!toolkitRes.ok) {
        reasons.push(`candidate toolkit URL returned HTTP ${toolkitRes.status ?? 'none'}`);
      }
    }

    managedAuthNote = `Managed-auth availability for ${appName} could not be confirmed automatically (${reasons.join('; ')}). Treat as unknown rather than assuming support.`;
  }

  const probeUrl = matchedInManagedDocs
    ? COMPOSIO_MANAGED_AUTH_DOCS_URL
    : toolkitUrl ?? COMPOSIO_MANAGED_AUTH_DOCS_URL;

  const probe: ProbeRecord = {
    probeType: 'composio_docs',
    method: 'GET',
    url: probeUrl,
    requestSummary: `GET ${COMPOSIO_MANAGED_AUTH_DOCS_URL}${toolkitUrl ? ` and GET ${toolkitUrl}` : ''}`,
    statusCode: probeStatus,
    responseSummary: managedAuthNote.slice(0, 300),
    findings: {
      status,
      managedDocsStatus: managedRes.status,
      toolkitDocsStatus: toolkitRes?.status ?? null,
      matchedInManagedDocs: Boolean(matchedInManagedDocs),
      toolkitPageFound: toolkitExists,
    },
    testedAt: checkedAt,
    ok: probeOk,
  };

  const evidenceId = `ev-composio-${safeSlug || 'app'}`;
  const isConfirmed = status === 'available' || status === 'available_with_limits' || status === 'not_available';

  const evidence: EvidenceItem[] = [
    {
      id: evidenceId,
      tag: isConfirmed ? 'TESTED' : 'UNKNOWN',
      claim: isConfirmed
        ? `Composio managed-auth check for ${appName} returned "${status}": ${managedAuthNote}`
        : `Composio managed-auth availability for ${appName} is unknown: ${managedAuthNote}`,
      excerpt,
      sourceUrl,
      sourceTitle: 'Composio Managed Auth Documentation',
      retrievedAt: checkedAt,
      probe,
      reasoning: null,
      howToVerify: isConfirmed ? null : howToVerify,
    },
  ];

  const check: ManagedAuthCheck = {
    provider: 'composio',
    status,
    docsUrl: COMPOSIO_MANAGED_AUTH_DOCS_URL,
    toolkitSlug: toolkitExists || matchedInManagedDocs ? safeSlug || null : null,
    managedAuthNote,
    pros: GENERAL_PROS,
    cons: GENERAL_CONS,
    tradeoffs: GENERAL_TRADEOFFS,
    claimIds: [evidenceId],
    checkedAt,
  };

  return {
    check,
    evidence,
    probe,
  };
}
