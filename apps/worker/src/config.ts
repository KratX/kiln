import { z } from 'zod';
import {
  PreviewIngressModeSchema,
  RESOURCE_CAPS,
  SandboxRuntimeModeSchema,
  type WorkerProfileCaps,
  type WorkerProfileId,
} from '@kiln/shared';

const WorkerEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  KILN_WORKER_ID: z.string().min(1).max(64).default('worker-local-1'),
  KILN_WORKER_PROFILE: z.enum(['profileA', 'profileB']).default('profileA'),
  SANDBOX_RUNTIME_MODE: SandboxRuntimeModeSchema.optional(),
  ALLOW_RUNC_IN_PROD: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),

  // Control plane pull-loop settings
  CONTROL_PLANE_URL: z.string().url().default('http://127.0.0.1:4000'),
  KILN_JWT_PRIVATE_KEY_PEM: z.string().optional(),
  PULL_INTERVAL_MS: z.coerce.number().int().min(250).max(30_000).default(1_500),
  PULL_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(60_000).default(25_000),

  // Status server (loopback only)
  WORKER_STATUS_HOST: z.string().default('127.0.0.1'),
  WORKER_STATUS_PORT: z.coerce.number().int().min(1).max(65535).default(4100),

  // Docker connection
  DOCKER_SOCKET_PATH: z.string().default(
    process.platform === 'win32' ? '//./pipe/docker_engine' : '/var/run/docker.sock',
  ),

  // Full-stack preview ingress
  PREVIEW_INGRESS_MODE: PreviewIngressModeSchema.optional(),
  CADDY_ADMIN_URL: z.string().url().default('http://127.0.0.1:2019'),
  CADDY_CONTAINER_NAME: z.string().min(1).default('kiln-caddy'),
  CADDY_ACCESS_LOG_PATH: z.string().default('/var/log/caddy/access.json'),
  DUCKDNS_DOMAIN: z.string().optional(),
  CF_TUNNEL_BASE_DOMAIN: z.string().optional(),

  // GHCR authentication (optional for public images)
  GHCR_USERNAME: z.string().optional(),
  GHCR_TOKEN: z.string().optional(),
});

export interface WorkerConfig {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly workerId: string;
  readonly profileId: WorkerProfileId;
  readonly caps: WorkerProfileCaps;
  /** Locked to 'runsc' (gVisor) in production unless ALLOW_RUNC_IN_PROD=true. */
  readonly runtimeMode: 'runsc' | 'runc';
  readonly controlPlaneUrl: string;
  readonly jwtPrivateKeyPem?: string;
  readonly pullIntervalMs: number;
  readonly pullTimeoutMs: number;
  readonly statusHost: string;
  readonly statusPort: number;
  readonly dockerSocketPath: string;
  readonly ingressMode: 'caddy-duckdns' | 'quick-tunnel' | 'cf-tunnel';
  readonly caddyAdminUrl: string;
  readonly caddyContainerName: string;
  readonly caddyAccessLogPath: string;
  readonly duckDnsDomain?: string;
  readonly cfTunnelBaseDomain?: string;
  readonly ghcrUsername?: string;
  readonly ghcrToken?: string;
}

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  const parsed = WorkerEnvSchema.parse(env);
  const runtimeMode =
    parsed.SANDBOX_RUNTIME_MODE ?? (parsed.NODE_ENV === 'production' ? 'runsc' : 'runc');

  if (parsed.NODE_ENV === 'production' && runtimeMode !== 'runsc' && !parsed.ALLOW_RUNC_IN_PROD) {
    throw new Error(
      "Refusing to run with 'runc' in production. Set SANDBOX_RUNTIME_MODE=runsc (gVisor) or explicitly opt out with ALLOW_RUNC_IN_PROD=true.",
    );
  }

  // Locked defaults: caddy-duckdns on live cloud VM (prod), quick-tunnel in local dev.
  const ingressMode =
    parsed.PREVIEW_INGRESS_MODE ??
    (parsed.NODE_ENV === 'production' ? 'caddy-duckdns' : 'quick-tunnel');

  if (ingressMode === 'caddy-duckdns' && !parsed.DUCKDNS_DOMAIN) {
    throw new Error('DUCKDNS_DOMAIN is required when PREVIEW_INGRESS_MODE=caddy-duckdns');
  }
  if (ingressMode === 'cf-tunnel' && !parsed.CF_TUNNEL_BASE_DOMAIN) {
    throw new Error('CF_TUNNEL_BASE_DOMAIN is required when PREVIEW_INGRESS_MODE=cf-tunnel');
  }

  const caps = RESOURCE_CAPS[parsed.KILN_WORKER_PROFILE];

  return {
    nodeEnv: parsed.NODE_ENV,
    workerId: parsed.KILN_WORKER_ID,
    profileId: parsed.KILN_WORKER_PROFILE,
    caps,
    runtimeMode,
    controlPlaneUrl: parsed.CONTROL_PLANE_URL.replace(/\/+$/, ''),
    jwtPrivateKeyPem: parsed.KILN_JWT_PRIVATE_KEY_PEM?.replaceAll('\\n', '\n'),
    pullIntervalMs: parsed.PULL_INTERVAL_MS,
    pullTimeoutMs: parsed.PULL_TIMEOUT_MS,
    statusHost: parsed.WORKER_STATUS_HOST,
    statusPort: parsed.WORKER_STATUS_PORT,
    dockerSocketPath: parsed.DOCKER_SOCKET_PATH,
    ingressMode,
    caddyAdminUrl: parsed.CADDY_ADMIN_URL.replace(/\/+$/, ''),
    caddyContainerName: parsed.CADDY_CONTAINER_NAME,
    caddyAccessLogPath: parsed.CADDY_ACCESS_LOG_PATH,
    duckDnsDomain: parsed.DUCKDNS_DOMAIN,
    cfTunnelBaseDomain: parsed.CF_TUNNEL_BASE_DOMAIN,
    ghcrUsername: parsed.GHCR_USERNAME,
    ghcrToken: parsed.GHCR_TOKEN,
  };
}
