import crypto from 'node:crypto';
import type {
  ComposioCheckResult,
  OAuthProbeOutput,
  RunPipelineParams,
} from '@/lib/interfaces';
import { makeUseCaseKey, type Guide, type SSEEvent } from '@/lib/schema';
import { classifyApp } from './classify';
import { TokenUsageTracker, getMaxDurationMs, isLlmConfigured, redactPotentialSecrets } from './llm';
import { researchApp, type ResearchOutput } from './research';
import { resolveApp } from './resolve';
import { synthesizeGuide } from './synthesize';
import { isQuotaErrorMessage } from './search';
import { verifyClaims, type VerifyResult } from './verify';

function emptyProbeOutput(): OAuthProbeOutput {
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

function emptyComposioResult(appName: string, slug: string): ComposioCheckResult {
  const now = new Date().toISOString();
  const docsUrl = 'https://docs.composio.dev/toolkits/managed-auth';
  return {
    check: {
      provider: 'composio',
      status: 'unknown',
      docsUrl,
      toolkitSlug: null,
      managedAuthNote: `Could not verify Composio managed auth availability for ${appName} during this run.`,
      pros: ['When available, a Managed OAuth App avoids registering and reviewing your own Provider OAuth App initially.'],
      cons: ['Shared verification/branding, vendor trust dependency, and potential scope/rate limits.'],
      tradeoffs: ['Fastest path to L1/L2 prototype vs owning your own Provider OAuth App for full brand/scope control.'],
      claimIds: ['composio-err'],
      checkedAt: now,
    },
    evidence: [
      {
        id: 'composio-err',
        tag: 'UNKNOWN',
        claim: `Composio managed auth check did not complete for ${appName}.`,
        excerpt: null,
        sourceUrl: docsUrl,
        sourceTitle: 'Composio Managed Auth Docs',
        retrievedAt: now,
        reasoning: null,
        howToVerify: `Check ${docsUrl} and https://docs.composio.dev/toolkits/${slug} directly.`,
      },
    ],
    probe: {
      probeType: 'composio_docs',
      method: 'GET',
      url: docsUrl,
      requestSummary: `GET ${docsUrl}`,
      statusCode: null,
      responseSummary: 'Composio check skipped or failed safely.',
      testedAt: now,
      ok: false,
    },
  };
}

export async function runPipeline(params: RunPipelineParams): Promise<Guide | null> {
  const startedAt = Date.now();
  const runId = crypto.randomUUID();
  const maxDurationMs = getMaxDurationMs();
  const tracker = new TokenUsageTracker();
  const partialReasons: string[] = [];
  const useCaseKey = makeUseCaseKey(params.useCase);

  const emit = (event: SSEEvent) => {
    try {
      params.emit(event);
    } catch {
      // client stream may already be closed
    }
  };

  if (!isLlmConfigured()) {
    partialReasons.push('GEMINI_API_KEY is not configured; using seed metadata and read-only HTTP probes only.');
  }

  // Hard overall deadline linked to caller AbortSignal
  const deadlineController = new AbortController();
  const onParentAbort = () => {
    deadlineController.abort(params.signal?.reason ?? new Error('Client aborted request'));
  };
  if (params.signal) {
    if (params.signal.aborted) {
      deadlineController.abort(params.signal.reason ?? new Error('Client aborted request'));
    } else {
      params.signal.addEventListener('abort', onParentAbort, { once: true });
    }
  }
  const deadlineTimer = setTimeout(() => {
    partialReasons.push(`Pipeline reached hard timeout budget (${Math.round(maxDurationMs / 1000)}s).`);
    deadlineController.abort(new Error(`Pipeline timeout after ${maxDurationMs}ms`));
  }, maxDurationMs);

  const signal = deadlineController.signal;

  try {
    // 1. RESOLVE
    emit({
      type: 'stage_start',
      stage: 'resolve',
      message: `Resolving "${params.query}"...`,
      timestamp: new Date().toISOString(),
    });

    const resolved = await resolveApp({
      query: params.query,
      slug: params.slug,
      selectedCandidate: params.selectedCandidate,
      tracker,
      signal,
      emit,
    });

    if (resolved.ambiguous && resolved.candidates.length >= 2 && !params.selectedCandidate) {
      emit({
        type: 'ambiguity',
        candidates: resolved.candidates,
        message: `"${params.query}" matches multiple software products. Select the exact app to investigate.`,
        timestamp: new Date().toISOString(),
      });
      emit({
        type: 'done',
        slug: null,
        durationMs: Date.now() - startedAt,
        cached: false,
        timestamp: new Date().toISOString(),
      });
      return null;
    }

    // 2. CLASSIFY + PARALLEL COMPOSIO CHECK + PARALLEL OAUTH DISCOVERY PROBE
    // Always run read-only OAuth discovery so TESTED probe evidence overrides ungrounded LLM guesses.
    emit({
      type: 'stage_start',
      stage: 'classify',
      message: `Classifying auth model, probing OAuth discovery & checking Composio for ${resolved.canonicalName}...`,
      timestamp: new Date().toISOString(),
    });

    const [classifySettled, composioSettled, preProbeSettled] = await Promise.allSettled([
      classifyApp({
        resolved,
        safeFetch: params.deps.safeFetch,
        tracker,
        signal,
        emit,
      }),
      params.deps.checkComposio(resolved.canonicalName, resolved.slug, signal),
      signal.aborted
        ? Promise.resolve(emptyProbeOutput())
        : params.deps.probeOAuth(resolved, signal),
    ]);

    const probeOutput: OAuthProbeOutput =
      preProbeSettled.status === 'fulfilled' ? preProbeSettled.value : emptyProbeOutput();

    if (preProbeSettled.status === 'rejected') {
      partialReasons.push('Read-only OAuth endpoint probe failed safely.');
    }

    const classification =
      classifySettled.status === 'fulfilled'
        ? classifySettled.value
        : {
            authType: 'unknown' as const,
            supportsOAuth2: false,
            supportsOAuth1a: false,
            supportsApiKey: false,
            shortCircuit: false,
            reason: `Classification error: ${redactPotentialSecrets(String(classifySettled.reason)).slice(0, 120)}`,
            evidence: [],
          };

    if (classifySettled.status === 'rejected') {
      partialReasons.push('Auth classification failed; treated as unknown.');
    }

    // Override false non-OAuth LLM classification when live RFC 8414/OIDC discovery succeeds
    const liveOAuthDiscovered = Boolean(
      probeOutput.authorizationEndpoint && probeOutput.tokenEndpoint
    );
    if (
      liveOAuthDiscovered &&
      (classification.authType === 'api_key_only' ||
        classification.authType === 'no_public_api' ||
        classification.authType === 'unknown')
    ) {
      classification.authType = 'oauth2';
      classification.supportsOAuth2 = true;
      classification.shortCircuit = false;
      classification.reason = `Live read-only discovery probe confirmed OAuth 2.0 endpoints (${probeOutput.authorizationEndpoint}), overriding LLM guess.`;
    }

    const composioResult: ComposioCheckResult =
      composioSettled.status === 'fulfilled'
        ? composioSettled.value
        : emptyComposioResult(resolved.canonicalName, resolved.slug);

    if (composioSettled.status === 'rejected') {
      partialReasons.push('Composio managed auth check failed safely.');
    }

    emit({
      type: 'probe_result',
      probe: composioResult.probe,
      timestamp: new Date().toISOString(),
    });

    for (const probe of probeOutput.probes) {
      emit({
        type: 'probe_result',
        probe,
        timestamp: new Date().toISOString(),
      });
    }

    // Early Partial Verdict immediately after Classify + Probe + Composio check
    emit({
      type: 'partial_verdict',
      slug: resolved.slug,
      appName: resolved.canonicalName,
      authType: classification.authType,
      managedAuthStatus: composioResult.check.status,
      managedAuthSlug: composioResult.check.toolkitSlug,
      shortCircuited: classification.shortCircuit,
      note: classification.reason,
      timestamp: new Date().toISOString(),
    });

    // 3. RESEARCH
    let research: ResearchOutput | null = null;

    emit({
      type: 'stage_start',
      stage: 'probe',
      message: `Completed ${probeOutput.probes.length} read-only OAuth/OIDC & portal probes.`,
      timestamp: new Date().toISOString(),
    });

    if (classification.shortCircuit) {
      emit({
        type: 'stage_start',
        stage: 'research',
        message: `Short-circuit (${classification.authType}): confirming official docs excerpts for ${resolved.canonicalName}...`,
        timestamp: new Date().toISOString(),
      });
      if (!signal.aborted) {
        try {
          research = await researchApp({
            resolved,
            useCase: params.useCase,
            safeFetch: params.deps.safeFetch,
            tracker,
            signal,
            emit,
            maxPagesOverride: 3,
            shortCircuitMode: true,
          });
        } catch {
          partialReasons.push('Focused official doc check during short-circuit did not complete.');
        }
      }
    } else {
      emit({
        type: 'stage_start',
        stage: 'research',
        message: `Researching official docs & community reports for ${resolved.canonicalName}...`,
        timestamp: new Date().toISOString(),
      });
      if (!signal.aborted) {
        try {
          research = await researchApp({
            resolved,
            useCase: params.useCase,
            safeFetch: params.deps.safeFetch,
            tracker,
            signal,
            emit,
          });
        } catch {
          partialReasons.push('Research stage encountered an error and returned partial results.');
        }
      }
    }

    if (research?.errors && research.errors.length > 0) {
      for (const re of research.errors) {
        partialReasons.push(redactPotentialSecrets(re).slice(0, 220));
      }
    }

    // If initial classification had no fetched source pages (e.g., unseen app with no docsHint),
    // re-classify using the pages discovered and fetched by researchApp() (zero extra fetches).
    // Skip when quota was already hit to avoid wasting free-tier LLM calls.
    if (
      classification.authType === 'unknown' &&
      research &&
      research.pages.length > 0 &&
      !research.quotaHit &&
      !signal.aborted
    ) {
      try {
        const prefetchedSnippets = research.pages
          .filter((p) => p.sourceType === 'official')
          .slice(0, 3)
          .map((p) => ({
            url: p.finalUrl,
            title: p.title,
            text: p.normalizedText.slice(0, 10_000),
          }));
        if (prefetchedSnippets.length > 0) {
          const reclassified = await classifyApp({
            resolved,
            safeFetch: params.deps.safeFetch,
            prefetchedSnippets,
            tracker,
            signal,
            emit,
          });
          if (reclassified.authType !== 'unknown') {
            classification.authType = reclassified.authType;
            classification.supportsOAuth2 = reclassified.supportsOAuth2;
            classification.supportsOAuth1a = reclassified.supportsOAuth1a;
            classification.supportsApiKey = reclassified.supportsApiKey;
            classification.shortCircuit = reclassified.shortCircuit;
            classification.reason = reclassified.reason;
            classification.evidence = reclassified.evidence;
          }
        }
      } catch {
        partialReasons.push('Post-research auth re-classification encountered an error.');
      }
    }

    // 4. VERIFY (deterministic excerpt match + LLM judge + conflict detection)
    emit({
      type: 'stage_start',
      stage: 'verify',
      message: `Verifying extracted excerpts against fetched page text...`,
      timestamp: new Date().toISOString(),
    });

    let verified: VerifyResult | null = null;
    if (research && research.rawClaims.length > 0 && !signal.aborted) {
      try {
        verified = await verifyClaims({
          rawClaims: research.rawClaims,
          pageTextMap: research.pageTextMap,
          sourceTypeByUrl: research.sourceTypeByUrl,
          tracker,
          signal,
          emit,
        });
      } catch {
        partialReasons.push('Claim verification stage encountered an error.');
      }
    } else {
      emit({
        type: 'claim_verified',
        verified: 0,
        downgraded: 0,
        dropped: 0,
        timestamp: new Date().toISOString(),
      });
    }

    // 5. SYNTHESIZE
    emit({
      type: 'stage_start',
      stage: 'synthesize',
      message: `Synthesizing cited guide & computing deterministic rubric score...`,
      timestamp: new Date().toISOString(),
    });

    const guide = await synthesizeGuide({
      resolved,
      classification,
      useCase: params.useCase,
      research,
      verified,
      probeOutput,
      composioResult,
      tracker,
      durationMs: Date.now() - startedAt,
      partialReasons,
      signal,
    });

    // 6. PUBLISH (persist safely so streaming never fails on DB errors)
    emit({
      type: 'stage_start',
      stage: 'publish',
      message: `Saving guide and telemetry for ${guide.appName}...`,
      timestamp: new Date().toISOString(),
    });

    // Free-tier rule:
    // - If 429 hit AFTER >= 1 OFFICIAL excerpt was verified, save the code-only partial guide
    //   (shouldOverwriteGuide protects any rated or more complete existing guide) and give a shareable link.
    // - If extraction failed on both providers OR 429 hit with ZERO verified OFFICIAL excerpts,
    //   do NOT cache as a guide and emit a clear Retry error.
    const quotaHit =
      Boolean(research?.quotaHit) ||
      Boolean(verified?.quotaHit) ||
      partialReasons.some((r) => isQuotaErrorMessage(r)) ||
      guide.verificationLedger.stats.partialReasons.some((r) => isQuotaErrorMessage(r));
    const hasVerifiedOfficial = guide.evidence.some(
      (e) =>
        e.tag === 'OFFICIAL' &&
        e.verification?.excerptMatched === true &&
        typeof e.excerpt === 'string' &&
        e.excerpt.trim().length > 0
    );
    const extractionFailed = Boolean(research?.extractionFailed);
    const shouldSkipCacheForQuota =
      quotaHit && !hasVerifiedOfficial && (guide.verdictCard.runState === 'failed' || !guide.verdictCard.rated);
    const shouldSkipCacheForFailure = shouldSkipCacheForQuota || extractionFailed;

    if (shouldSkipCacheForFailure) {
      const failMsg = extractionFailed
        ? `Claim extraction failed on both LLM providers (Gemini and Groq)${
            research?.extractionError ? `: ${redactPotentialSecrets(research.extractionError).slice(0, 140)}` : ''
          }. This run was NOT saved as a guide. Please wait briefly and click Retry.`
        : 'Search or LLM quota exceeded (HTTP 429). This run was NOT cached as a guide. Wait briefly or check provider quota/keys, then click Retry.';
      emit({
        type: 'error',
        stage: 'publish',
        message: failMsg,
        recoverable: false,
        timestamp: new Date().toISOString(),
      });
      const recordFn = params.deps.recordGuideRun ?? (await import('@/lib/db')).recordGuideRun;
      await recordFn({
        id: runId,
        slug: guide.slug,
        query: params.query,
        useCaseKey,
        status: 'failed',
        durationMs: Date.now() - startedAt,
        inputTokens: guide.verificationLedger.stats.inputTokens,
        outputTokens: guide.verificationLedger.stats.outputTokens,
        estimatedCostUsd: guide.verificationLedger.stats.estimatedCostUsd,
        errorMessage: failMsg,
      });
      emit({
        type: 'done',
        slug: null,
        durationMs: Date.now() - startedAt,
        cached: false,
        timestamp: new Date().toISOString(),
      });
      return guide;
    }

    try {
      const saveFn = params.deps.saveGuide ?? (await import('@/lib/db')).saveGuide;
      await saveFn(guide);
    } catch (dbErr) {
      emit({
        type: 'error',
        stage: 'publish',
        message: `Guide generated, but persistence failed: ${redactPotentialSecrets(dbErr instanceof Error ? dbErr.message : 'DB error').slice(0, 140)}`,
        recoverable: true,
        timestamp: new Date().toISOString(),
      });
    }

    const recordFn = params.deps.recordGuideRun ?? (await import('@/lib/db')).recordGuideRun;
    await recordFn({
      id: runId,
      slug: guide.slug,
      query: params.query,
      useCaseKey,
      status: guide.verdictCard.shortCircuited
        ? 'short_circuited'
        : guide.verificationLedger.stats.partial
          ? 'partial'
          : 'completed',
      durationMs: Date.now() - startedAt,
      inputTokens: guide.verificationLedger.stats.inputTokens,
      outputTokens: guide.verificationLedger.stats.outputTokens,
      estimatedCostUsd: guide.verificationLedger.stats.estimatedCostUsd,
      errorMessage:
        guide.verificationLedger.stats.partialReasons.length > 0
          ? guide.verificationLedger.stats.partialReasons.join(' | ').slice(0, 400)
          : null,
    });

    emit({
      type: 'guide_ready',
      slug: guide.slug,
      useCaseKey,
      cached: false,
      guide,
      timestamp: new Date().toISOString(),
    });

    emit({
      type: 'done',
      slug: guide.slug,
      durationMs: Date.now() - startedAt,
      cached: false,
      timestamp: new Date().toISOString(),
    });

    return guide;
  } catch (err) {
    const safeMsg = redactPotentialSecrets(err instanceof Error ? err.message : 'Unexpected pipeline failure');
    emit({
      type: 'error',
      message: safeMsg,
      recoverable: false,
      timestamp: new Date().toISOString(),
    });
    const recordFn = params.deps.recordGuideRun ?? (await import('@/lib/db')).recordGuideRun;
    await recordFn({
      id: runId,
      slug: params.slug ?? 'unknown',
      query: params.query,
      useCaseKey,
      status: 'failed',
      durationMs: Date.now() - startedAt,
      inputTokens: tracker.inputTokens,
      outputTokens: tracker.outputTokens,
      estimatedCostUsd: tracker.totalEstimatedCostUsd(),
      errorMessage: safeMsg.slice(0, 400),
    });
    emit({
      type: 'done',
      slug: null,
      durationMs: Date.now() - startedAt,
      cached: false,
      timestamp: new Date().toISOString(),
    });
    return null;
  } finally {
    clearTimeout(deadlineTimer);
    if (params.signal) {
      params.signal.removeEventListener('abort', onParentAbort);
    }
  }
}
