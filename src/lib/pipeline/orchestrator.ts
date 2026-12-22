import crypto from 'node:crypto';
import { recordGuideRun, saveGuide } from '@/lib/db';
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

    // 2. CLASSIFY + PARALLEL COMPOSIO CHECK
    emit({
      type: 'stage_start',
      stage: 'classify',
      message: `Classifying auth model & checking Composio managed auth for ${resolved.canonicalName}...`,
      timestamp: new Date().toISOString(),
    });

    const [classifySettled, composioSettled] = await Promise.allSettled([
      classifyApp({
        resolved,
        safeFetch: params.deps.safeFetch,
        tracker,
        signal,
        emit,
      }),
      params.deps.checkComposio(resolved.canonicalName, resolved.slug, signal),
    ]);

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

    // Early Partial Verdict immediately after Classify + Composio check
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

    // 3. RESEARCH & PROBE (parallelized where appropriate)
    let research: ResearchOutput | null = null;
    let probeOutput: OAuthProbeOutput = emptyProbeOutput();

    if (classification.shortCircuit) {
      // Focused lightweight official doc fetch so short-circuit verdicts have real verified excerpts!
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
      emit({
        type: 'stage_start',
        stage: 'probe',
        message: `Skipped OAuth endpoint probes because authType is ${classification.authType}.`,
        timestamp: new Date().toISOString(),
      });
    } else {
      emit({
        type: 'stage_start',
        stage: 'research',
        message: `Researching official docs & community reports for ${resolved.canonicalName}...`,
        timestamp: new Date().toISOString(),
      });
      emit({
        type: 'stage_start',
        stage: 'probe',
        message: `Running read-only OAuth/OIDC discovery & portal probes...`,
        timestamp: new Date().toISOString(),
      });

      const [researchSettled, probeSettled] = await Promise.allSettled([
        signal.aborted
          ? Promise.resolve(null)
          : researchApp({
              resolved,
              useCase: params.useCase,
              safeFetch: params.deps.safeFetch,
              tracker,
              signal,
              emit,
            }),
        signal.aborted
          ? Promise.resolve(emptyProbeOutput())
          : params.deps.probeOAuth(resolved, signal),
      ]);

      if (researchSettled.status === 'fulfilled') {
        research = researchSettled.value;
      } else {
        partialReasons.push('Research stage encountered an error and returned partial results.');
      }

      if (probeSettled.status === 'fulfilled') {
        probeOutput = probeSettled.value;
        for (const probe of probeOutput.probes) {
          emit({
            type: 'probe_result',
            probe,
            timestamp: new Date().toISOString(),
          });
        }
      } else {
        partialReasons.push('Read-only OAuth endpoint probe failed safely.');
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

    try {
      await saveGuide(guide);
    } catch (dbErr) {
      emit({
        type: 'error',
        stage: 'publish',
        message: `Guide generated, but persistence failed: ${redactPotentialSecrets(dbErr instanceof Error ? dbErr.message : 'DB error').slice(0, 140)}`,
        recoverable: true,
        timestamp: new Date().toISOString(),
      });
    }

    await recordGuideRun({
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
    await recordGuideRun({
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
