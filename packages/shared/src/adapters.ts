import type {
  DeployRequest,
  PreviewHostType,
  PreviewIngressMode,
  RunRequest,
  RunResult,
  RunnerBackend,
} from './schemas.js';

/**
 * Pluggable Mode A runner interface.
 * Implementations: in-browser WASM (Pyodide/QuickJS), kiln-worker (gVisor/runc), or Modal.
 */
export interface CodeRunner {
  readonly backend: RunnerBackend;
  supports(language: RunRequest['language']): boolean;
  execute(request: RunRequest, signal?: AbortSignal): Promise<RunResult>;
}

export interface BuildArtifact {
  readonly hostType: PreviewHostType;
  readonly commitSha: string;
  readonly cacheKey: string;
  /** Immutable image digest when hostType === 'container'. */
  readonly imageDigest?: string;
  /** Detected listening container port when hostType === 'container'. */
  readonly detectedPort?: number;
  /** Uploaded static site URL when hostType === 'static'. */
  readonly staticUrl?: string;
}

export interface BuildLogCallback {
  (stream: 'stdout' | 'stderr', chunk: string): void;
}

/**
 * Pluggable Mode B builder interface.
 * Implementations: GitHub Actions + Railpack/BuildKit -> GHCR (default) or local in-worker BuildKit.
 */
export interface PreviewBuilder {
  readonly id: 'github-actions' | 'local-buildkit';
  build(
    deployId: string,
    request: DeployRequest,
    onLog: BuildLogCallback,
    signal?: AbortSignal,
  ): Promise<BuildArtifact>;
}

export interface HostedPreview {
  readonly deployId: string;
  readonly slug: string;
  readonly hostType: PreviewHostType;
  readonly previewUrl: string;
  readonly expiresAt: string;
}

/**
 * Pluggable Mode B host interface.
 * Implementations: Cloudflare Pages/R2 (static), kiln-worker gVisor container (full-stack).
 */
export interface PreviewHost {
  readonly hostType: PreviewHostType;
  start(deployId: string, slug: string, artifact: BuildArtifact): Promise<HostedPreview>;
  stop(deployId: string, slug: string): Promise<void>;
}

export interface IngressRoute {
  readonly slug: string;
  readonly targetUrl: string;
  readonly publicUrl: string;
}

/**
 * Pluggable full-stack preview ingress interface.
 * Implementations: 'caddy-duckdns' (live cloud VM), 'quick-tunnel' (local dev), 'cf-tunnel'.
 */
export interface PreviewIngress {
  readonly mode: PreviewIngressMode;
  register(slug: string, internalTargetUrl: string): Promise<IngressRoute>;
  remove(slug: string): Promise<void>;
  reconcile?(activeRoutes: readonly { slug: string; internalTargetUrl: string }[]): Promise<void>;
}
