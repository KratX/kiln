import { z } from 'zod';

const ControlPlaneEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  HOST: z.string().default('0.0.0.0'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  CORS_ORIGIN: z.string().default('*'),
  PUBLIC_URL: z.string().url().default('http://localhost:4000'),

  // Auth / signing keys
  KILN_JWT_PRIVATE_KEY_PEM: z.string().optional(),
  KILN_JWT_PUBLIC_KEY_PEM: z.string().optional(),
  KILN_CALLBACK_SECRET: z.string().optional(),

  // Data stores (optional in local standalone dev — health checks NEVER touch Neon!)
  DATABASE_URL: z.string().optional(),
  UPSTASH_REDIS_REST_URL: z.string().optional(),
  UPSTASH_REDIS_REST_TOKEN: z.string().optional(),

  // GitHub Actions offloaded builder (optional)
  GITHUB_BUILD_REPO: z.string().optional(),
  GITHUB_DISPATCH_TOKEN: z.string().optional(),

  // Rate limits & timeouts
  RUN_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(1).default(30),
  DEPLOY_RATE_LIMIT_PER_HOUR: z.coerce.number().int().min(1).default(10),
  RUN_TIMEOUT_WAIT_MS: z.coerce.number().int().min(1000).max(60_000).default(20_000),
});

export interface ControlPlaneConfig {
  readonly nodeEnv: 'development' | 'test' | 'production';
  readonly host: string;
  readonly port: number;
  readonly corsOrigin: string;
  readonly publicUrl: string;
  readonly jwtPrivateKeyPem?: string;
  readonly jwtPublicKeyPem?: string;
  readonly callbackSecret?: string;
  readonly databaseUrl?: string;
  readonly upstashUrl?: string;
  readonly upstashToken?: string;
  readonly githubBuildRepo?: string;
  readonly githubDispatchToken?: string;
  readonly runRateLimitPerMin: number;
  readonly deployRateLimitPerHour: number;
  readonly runTimeoutWaitMs: number;
}

export function loadControlPlaneConfig(env: NodeJS.ProcessEnv = process.env): ControlPlaneConfig {
  const parsed = ControlPlaneEnvSchema.parse(env);
  return {
    nodeEnv: parsed.NODE_ENV,
    host: parsed.HOST,
    port: parsed.PORT,
    corsOrigin: parsed.CORS_ORIGIN,
    publicUrl: parsed.PUBLIC_URL.replace(/\/+$/, ''),
    jwtPrivateKeyPem: parsed.KILN_JWT_PRIVATE_KEY_PEM?.replaceAll('\\n', '\n'),
    jwtPublicKeyPem: parsed.KILN_JWT_PUBLIC_KEY_PEM?.replaceAll('\\n', '\n'),
    callbackSecret: parsed.KILN_CALLBACK_SECRET,
    databaseUrl: parsed.DATABASE_URL,
    upstashUrl: parsed.UPSTASH_REDIS_REST_URL,
    upstashToken: parsed.UPSTASH_REDIS_REST_TOKEN,
    githubBuildRepo: parsed.GITHUB_BUILD_REPO,
    githubDispatchToken: parsed.GITHUB_DISPATCH_TOKEN,
    runRateLimitPerMin: parsed.RUN_RATE_LIMIT_PER_MIN,
    deployRateLimitPerHour: parsed.DEPLOY_RATE_LIMIT_PER_HOUR,
    runTimeoutWaitMs: parsed.RUN_TIMEOUT_WAIT_MS,
  };
}
