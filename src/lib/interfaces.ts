import type {
  EvidenceItem,
  ManagedAuthCheck,
  ProbeRecord,
  ResolveResult,
  SSEEvent,
  UseCaseContext,
} from './schema';

export interface SafeFetchOptions {
  method?: 'GET' | 'HEAD' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
}

export interface SafeFetchResult {
  ok: boolean;
  status: number | null;
  finalUrl: string;
  contentType: string;
  text: string;
  bytesRead: number;
  redirectChain: string[];
  error?: string;
  blockedReason?: string;
}

export type SafeFetchFn = (url: string, options?: SafeFetchOptions) => Promise<SafeFetchResult>;

export interface OAuthProbeOutput {
  probes: ProbeRecord[];
  evidence: EvidenceItem[];
  supportsPkce: boolean | null;
  supportsDcr: boolean | null;
  authorizationEndpoint: string | null;
  tokenEndpoint: string | null;
  issuer: string | null;
  portalWallDetected: boolean | null;
  portalWallNote: string | null;
}

export interface ComposioCheckResult {
  check: ManagedAuthCheck;
  evidence: EvidenceItem[];
  probe: ProbeRecord;
}

export interface PipelineDeps {
  safeFetch: SafeFetchFn;
  probeOAuth: (resolved: ResolveResult, signal?: AbortSignal) => Promise<OAuthProbeOutput>;
  checkComposio: (appName: string, slug: string, signal?: AbortSignal) => Promise<ComposioCheckResult>;
}

export interface RunPipelineParams {
  query: string;
  slug?: string;
  useCase: UseCaseContext;
  refresh?: boolean;
  selectedCandidate?: ResolveResult['candidates'][number];
  emit: (event: SSEEvent) => void;
  signal?: AbortSignal;
  deps: PipelineDeps;
}
