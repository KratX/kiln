import { z } from 'zod';
import {
  MAX_CODE_BYTES,
  MAX_STDIN_BYTES,
  RESERVED_SLUGS,
  WORKER_JWT_MAX_TTL_SECONDS,
} from './constants.js';
import { LanguageSchema } from './runtimes.js';

const encoder = new TextEncoder();
const byteLength = (value: string): number => encoder.encode(value).byteLength;

// Strict public GitHub HTTPS URL only (blocks file://, ext::, credentials, queries, fragments).
const GITHUB_HTTPS_REGEX = /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+(?:\.git)?$/;

export const GitHubHttpsUrlSchema = z
  .string()
  .trim()
  .regex(GITHUB_HTTPS_REGEX, 'Must be a valid public https://github.com/<owner>/<repo> URL');

// Safe git branch/ref name (rejects leading '-', '..', spaces, and control characters).
const SAFE_BRANCH_REGEX = /^(?!-)(?!.*\.\.)(?!.*[\s~^:?*[\]\\])[A-Za-z0-9._/-]{1,128}$/;

export const ValidBranchSchema = z
  .string()
  .trim()
  .regex(SAFE_BRANCH_REGEX, 'Invalid git branch name');

// DNS-safe preview slug (2–32 chars lowercase alphanumeric + inner hyphens).
const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

export const ValidSlugSchema = z
  .string()
  .trim()
  .regex(SLUG_REGEX, 'Slug must be 1-32 chars of lowercase letters, numbers, or inner hyphens')
  .refine((slug) => !RESERVED_SLUGS.has(slug), 'Slug is reserved');

// Immutable OCI image reference pinned strictly by sha256 digest (rejects mutable tags).
const IMAGE_DIGEST_REGEX = /^[a-z0-9./:_-]+@sha256:[a-f0-9]{64}$/;

export const ImageDigestRefSchema = z
  .string()
  .trim()
  .regex(IMAGE_DIGEST_REGEX, 'Image reference must be pinned by @sha256:<64-hex>');

// ---------------------------------------------------------------------------
// Mode A — Instant Execution
// ---------------------------------------------------------------------------

export const RunnerBackendSchema = z.enum(['wasm', 'gvisor', 'runc', 'modal']);
export type RunnerBackend = z.infer<typeof RunnerBackendSchema>;

export const ExecutionModeSchema = z.enum(['warm_hit', 'cold_start', 'browser_wasm']);
export type ExecutionMode = z.infer<typeof ExecutionModeSchema>;

export const ExitReasonSchema = z.enum([
  'ok',
  'runtime_error',
  'compile_error',
  'timeout',
  'oom',
  'output_limit',
]);
export type ExitReason = z.infer<typeof ExitReasonSchema>;

export const RunRequestSchema = z.object({
  language: LanguageSchema,
  code: z.string().refine((s) => byteLength(s) <= MAX_CODE_BYTES, {
    message: `Code exceeds ${MAX_CODE_BYTES} bytes`,
  }),
  stdin: z
    .string()
    .refine((s) => byteLength(s) <= MAX_STDIN_BYTES, {
      message: `stdin exceeds ${MAX_STDIN_BYTES} bytes`,
    })
    .optional(),
  preferBackend: z.enum(['auto', 'wasm', 'server']).default('auto'),
});
export type RunRequest = z.infer<typeof RunRequestSchema>;

export const RunResultSchema = z.object({
  backend: RunnerBackendSchema,
  stdout: z.string(),
  stderr: z.string(),
  exitCode: z.number().int(),
  exitReason: ExitReasonSchema,
  executionMode: ExecutionModeSchema,
  queueWaitMs: z.number().nonnegative(),
  execMs: z.number().nonnegative(),
  stdoutTruncated: z.boolean(),
  stderrTruncated: z.boolean(),
  peakMemoryBytes: z.number().nonnegative().optional(),
});
export type RunResult = z.infer<typeof RunResultSchema>;

// ---------------------------------------------------------------------------
// Mode B — Preview Deployments & SSE Events
// ---------------------------------------------------------------------------

export const PreviewHostTypeSchema = z.enum(['static', 'container']);
export type PreviewHostType = z.infer<typeof PreviewHostTypeSchema>;

export const PreviewIngressModeSchema = z.enum(['caddy-duckdns', 'quick-tunnel', 'cf-tunnel']);
export type PreviewIngressMode = z.infer<typeof PreviewIngressModeSchema>;

export const DeployStatusSchema = z.enum([
  'queued',
  'cloning',
  'building',
  'pushing',
  'pulling',
  'starting',
  'active',
  'reaping',
  'deleted',
  'failed',
]);
export type DeployStatus = z.infer<typeof DeployStatusSchema>;

export const DeployRequestSchema = z.object({
  repoUrl: GitHubHttpsUrlSchema,
  branch: ValidBranchSchema.default('main'),
  slug: ValidSlugSchema.optional(),
  mode: z.enum(['auto', 'static', 'container']).default('auto'),
});
export type DeployRequest = z.infer<typeof DeployRequestSchema>;

export const DeployEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('status'),
    deployId: z.string().min(1),
    status: DeployStatusSchema,
    timestamp: z.string().datetime(),
    message: z.string().optional(),
  }),
  z.object({
    type: z.literal('log'),
    deployId: z.string().min(1),
    stream: z.enum(['stdout', 'stderr']),
    chunk: z.string(),
    timestamp: z.string().datetime(),
  }),
  z.object({
    type: z.literal('ready'),
    deployId: z.string().min(1),
    previewUrl: z.string().url(),
    hostType: PreviewHostTypeSchema,
    commitSha: z.string().regex(/^[a-f0-9]{40}$/),
    expiresAt: z.string().datetime(),
    cacheHit: z.boolean(),
  }),
  z.object({
    type: z.literal('error'),
    deployId: z.string().min(1),
    code: z.string().min(1),
    message: z.string(),
  }),
  z.object({
    type: z.literal('closed'),
    deployId: z.string().min(1),
    reason: z.enum(['idle_timeout', 'hard_ttl', 'user_deleted', 'evicted', 'failed']),
  }),
]);
export type DeployEvent = z.infer<typeof DeployEventSchema>;

// ---------------------------------------------------------------------------
// Pull-Based Worker Job Contracts & Auth Claims
// ---------------------------------------------------------------------------

export const WorkerJobSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('instant_run'),
    jobId: z.string().min(1),
    request: RunRequestSchema,
  }),
  z.object({
    kind: z.literal('start_preview'),
    jobId: z.string().min(1),
    deployId: z.string().min(1),
    slug: ValidSlugSchema,
    commitSha: z.string().regex(/^[a-f0-9]{40}$/),
    imageDigest: ImageDigestRefSchema,
    port: z.number().int().min(1).max(65535),
    env: z.record(z.string(), z.string()).optional(),
  }),
  z.object({
    kind: z.literal('stop_preview'),
    jobId: z.string().min(1),
    deployId: z.string().min(1),
    slug: ValidSlugSchema,
    reason: z.enum(['idle_timeout', 'hard_ttl', 'user_deleted', 'evicted']),
  }),
]);
export type WorkerJob = z.infer<typeof WorkerJobSchema>;

export const WorkerTokenClaimsSchema = z
  .object({
    iss: z.string().min(1),
    aud: z.literal('kiln-control-plane'),
    workerId: z.string().min(1).max(64),
    jti: z.string().min(8).max(128),
    iat: z.number().int().positive(),
    exp: z.number().int().positive(),
  })
  .refine((claims) => claims.exp > claims.iat && claims.exp - claims.iat <= WORKER_JWT_MAX_TTL_SECONDS, {
    message: `Worker JWT lifetime must be between 1 and ${WORKER_JWT_MAX_TTL_SECONDS} seconds`,
  });
export type WorkerTokenClaims = z.infer<typeof WorkerTokenClaimsSchema>;

export const StreamTokenClaimsSchema = z.object({
  iss: z.string().min(1),
  aud: z.literal('kiln-stream'),
  sub: z.string().min(1),
  deployId: z.string().min(1),
  jti: z.string().min(8).max(128),
  iat: z.number().int().positive(),
  exp: z.number().int().positive(),
});
export type StreamTokenClaims = z.infer<typeof StreamTokenClaimsSchema>;

export const WorkerStatusSnapshotSchema = z.object({
  workerId: z.string().min(1),
  profile: z.enum(['profileA', 'profileB']),
  runtimeMode: z.enum(['runsc', 'runc']),
  ingressMode: PreviewIngressModeSchema,
  uptimeSeconds: z.number().nonnegative(),
  freeMemoryBytes: z.number().nonnegative(),
  diskUsedPercent: z.number().min(0).max(100),
  warmPoolByLang: z.record(LanguageSchema, z.number().int().nonnegative()),
  pendingTeardowns: z.number().int().nonnegative(),
  activePreviews: z.number().int().nonnegative(),
  activeBuilds: z.number().int().nonnegative(),
  queueDepth: z.number().int().nonnegative(),
  timestamp: z.string().datetime(),
});
export type WorkerStatusSnapshot = z.infer<typeof WorkerStatusSnapshotSchema>;
