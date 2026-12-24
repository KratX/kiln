export const KILN_LABEL_PREFIX = 'kiln';

export const KILN_LABELS = {
  managedBy: 'managed-by',
  managedByValue: 'kiln',
  mode: 'kiln.mode',
  lang: 'kiln.lang',
  slug: 'kiln.slug',
  deployId: 'kiln.deploy-id',
  commitSha: 'kiln.commit-sha',
  createdAt: 'kiln.created-at',
  expiresAt: 'kiln.expires-at',
} as const;

/** Reserved Docker bridge subnet pool for preview containers (matched by DOCKER-USER iptables). */
export const PREVIEW_SUBNET_POOL = '10.200.0.0/16';

/** Reserved subdomains that users cannot claim as preview slugs. */
export const RESERVED_SLUGS = new Set<string>([
  'www',
  'api',
  'admin',
  'preview',
  'app',
  'auth',
  'status',
  'worker',
  'mail',
  'static',
  'docs',
  'cdn',
  'kiln',
]);

// Hard payload & resource guardrails (bytes / ms / MB)
export const MAX_CODE_BYTES = 65_536; // 64 KB
export const MAX_STDIN_BYTES = 16_384; // 16 KB
export const MAX_OUTPUT_BYTES = 65_536; // 64 KB per stream cap
export const MAX_LOG_TAIL_BYTES = 65_536; // 64 KB retained in Postgres

export const MAX_REPO_SIZE_MB = 100;
export const MAX_EXTRACTED_SIZE_MB = 250;
export const BUILD_TIMEOUT_MS = 5 * 60_000; // 5 minutes

export const PREVIEW_IDLE_TTL_MS = 15 * 60_000; // 15 minutes
export const PREVIEW_HARD_TTL_MS = 60 * 60_000; // 60 minutes absolute cap
export const REAPER_INTERVAL_MS = 60_000; // 60 seconds

export const WORKER_JWT_MAX_TTL_SECONDS = 60;
export const STREAM_TOKEN_TTL_SECONDS = 15 * 60;
export const MAX_CONCURRENT_TEARDOWNS = 8;

export const DISK_WARN_PERCENT = 65;
export const DISK_PAUSE_PERCENT = 75;

export interface WorkerProfileCaps {
  readonly id: 'profileA' | 'profileB';
  readonly description: string;
  readonly maxConcurrentBuilds: number;
  readonly maxPendingBuilds: number;
  readonly buildMemoryBytes: number;
  readonly buildNanoCpus: number;
  readonly maxLivePreviews: number;
  readonly previewMemoryBytes: number;
  readonly previewNanoCpus: number;
  readonly previewPidsLimit: number;
  readonly minFreeHostMemoryBytes: number;
  readonly enableLocalBuilder: boolean;
}

const MB = 1024 * 1024;
const GB = 1024 * MB;

export const RESOURCE_CAPS = {
  /** Tiny pull-only worker node (1–2 GB RAM, offloaded GitHub Actions builds). */
  profileA: {
    id: 'profileA',
    description: 'Pull-only tiny node (1-2 GB RAM, GitHub Actions -> GHCR builds)',
    maxConcurrentBuilds: 0,
    maxPendingBuilds: 0,
    buildMemoryBytes: 0,
    buildNanoCpus: 0,
    maxLivePreviews: 2,
    previewMemoryBytes: 256 * MB,
    previewNanoCpus: 500_000_000, // 0.5 vCPU
    previewPidsLimit: 100,
    minFreeHostMemoryBytes: 256 * MB,
    enableLocalBuilder: false,
  },
  /** Full Oracle Always Free ARM node (2 OCPUs / 12 GB RAM). */
  profileB: {
    id: 'profileB',
    description: 'Oracle Always Free ARM node (2 OCPUs / 12 GB RAM)',
    maxConcurrentBuilds: 1,
    maxPendingBuilds: 5,
    buildMemoryBytes: 3 * GB,
    buildNanoCpus: 1_500_000_000, // 1.5 vCPU
    maxLivePreviews: 6,
    previewMemoryBytes: 512 * MB,
    previewNanoCpus: 500_000_000, // 0.5 vCPU
    previewPidsLimit: 100,
    minFreeHostMemoryBytes: 1536 * MB, // 1.5 GB protected headroom
    enableLocalBuilder: true,
  },
} as const satisfies Record<'profileA' | 'profileB', WorkerProfileCaps>;

export type WorkerProfileId = keyof typeof RESOURCE_CAPS;
