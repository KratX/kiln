import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { neon } from '@neondatabase/serverless';
import { desc, eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/neon-http';
import { SignJWT, importPKCS8, importSPKI, jwtVerify } from 'jose';
import { z } from 'zod';
import {
  DeployRequestSchema,
  ImageDigestRefSchema,
  LanguageSchema,
  MAX_CODE_BYTES,
  RunRequestSchema,
  RunResultSchema,
  STREAM_TOKEN_TTL_SECONDS,
  ValidSlugSchema,
  WorkerTokenClaimsSchema,
  parseGitHubOwnerRepo,
  type DeployEvent,
  type WorkerJob,
} from '@kiln/shared';
import * as schema from './db/schema.js';

export interface CfEnv {
  NODE_ENV?: string;
  CORS_ORIGIN?: string;
  PUBLIC_URL?: string;
  DATABASE_URL?: string;
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
  KILN_JWT_PRIVATE_KEY_PEM?: string;
  KILN_JWT_PUBLIC_KEY_PEM?: string;
  KILN_CALLBACK_SECRET?: string;
  GITHUB_BUILD_REPO?: string;
  GITHUB_DISPATCH_TOKEN?: string;
  RUN_RATE_LIMIT_PER_MIN?: string;
  DEPLOY_RATE_LIMIT_PER_HOUR?: string;
}

const enc = new TextEncoder();

const CreateSnippetSchema = z.object({
  title: z.string().trim().min(1).max(80),
  language: LanguageSchema,
  code: z.string().refine((s) => enc.encode(s).byteLength <= MAX_CODE_BYTES, {
    message: `Code exceeds ${MAX_CODE_BYTES} bytes`,
  }),
});

const BuildCallbackSchema = z.object({
  deployId: z.string().min(1),
  slug: ValidSlugSchema,
  commitSha: z.string().regex(/^[a-f0-9]{40}$/),
  ok: z.boolean(),
  hostType: z.enum(['static', 'container']),
  staticUrl: z.string().url().optional(),
  imageDigest: ImageDigestRefSchema.optional(),
  detectedPort: z.number().int().min(1).max(65535).default(3000),
  error: z.string().optional(),
});

const WorkerResultBodySchema = z.object({
  jobId: z.string().min(1),
  ok: z.boolean(),
  kind: z.enum(['instant_run', 'start_preview', 'stop_preview']),
  result: RunResultSchema.optional(),
  deployId: z.string().optional(),
  previewUrl: z.string().url().optional(),
  expiresAt: z.string().datetime().optional(),
  error: z.string().optional(),
});

// ---------------------------------------------------------------------------
// Edge helpers (pure Web Crypto + Upstash REST + Neon HTTP — zero Node APIs)
// ---------------------------------------------------------------------------

function normalizePem(pem: string | undefined): string | undefined {
  return pem?.replaceAll('\\n', '\n');
}

function getDb(env: CfEnv) {
  if (!env.DATABASE_URL) return undefined;
  return drizzle(neon(env.DATABASE_URL), { schema });
}

async function upstashPipeline(
  env: CfEnv,
  commands: (string | number)[][],
): Promise<{ result?: unknown }[] | null> {
  if (!env.UPSTASH_REDIS_REST_URL || !env.UPSTASH_REDIS_REST_TOKEN) return null;
  const base = env.UPSTASH_REDIS_REST_URL.replace(/\/+$/, '');
  const res = await fetch(`${base}/pipeline`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${env.UPSTASH_REDIS_REST_TOKEN}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(commands),
  });
  if (!res.ok) return null;
  return (await res.json()) as { result?: unknown }[];
}

async function checkRateLimit(
  env: CfEnv,
  key: string,
  limit: number,
  windowSeconds: number,
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const bucket = Math.floor(Date.now() / (windowSeconds * 1000));
  const redisKey = `rl:${key}:${bucket}`;
  const out = await upstashPipeline(env, [
    ['INCR', redisKey],
    ['EXPIRE', redisKey, windowSeconds],
  ]);
  if (!out) return { allowed: true, retryAfterSeconds: 0 };
  const count = Number(out[0]?.result ?? 1);
  return {
    allowed: count <= limit,
    retryAfterSeconds: count <= limit ? 0 : windowSeconds,
  };
}

async function sha256Hex(input: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', enc.encode(input));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function verifyHmacSha256(secret: string, body: string, header: string | undefined): Promise<boolean> {
  if (!header?.startsWith('sha256=')) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = new Uint8Array(await crypto.subtle.sign('HMAC', key, enc.encode(body)));
  const expected = `sha256=${[...sig].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
  if (header.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < header.length; i += 1) {
    diff |= header.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

async function verifyWorkerJwt(env: CfEnv, authHeader: string | undefined) {
  const pubPem = normalizePem(env.KILN_JWT_PUBLIC_KEY_PEM);
  if (!pubPem) return { ok: false as const, status: 503 as const, error: 'JWT public key not configured' };
  if (!authHeader?.startsWith('Bearer ')) {
    return { ok: false as const, status: 401 as const, error: 'Missing Bearer token' };
  }
  const token = authHeader.slice('Bearer '.length).trim();
  const key = await importSPKI(pubPem, 'EdDSA');

  let payload: unknown;
  try {
    const verified = await jwtVerify(token, key, {
      issuer: 'kiln-worker',
      audience: 'kiln-control-plane',
      algorithms: ['EdDSA'],
    });
    payload = verified.payload;
  } catch {
    return { ok: false as const, status: 401 as const, error: 'Invalid or expired worker token' };
  }

  const parsed = WorkerTokenClaimsSchema.safeParse(payload);
  if (!parsed.success) {
    return { ok: false as const, status: 401 as const, error: 'Malformed worker token claims' };
  }

  // Global atomic replay protection across all Cloudflare PoPs via Upstash SET NX EX.
  const jtiKey = `kiln:jti:${parsed.data.jti}`;
  const res = await upstashPipeline(env, [['SET', jtiKey, '1', 'NX', 'EX', '90']]);
  if (res && res[0]?.result !== 'OK') {
    return { ok: false as const, status: 401 as const, error: 'Replay detected: duplicate jti' };
  }
  return { ok: true as const, claims: parsed.data };
}

async function mintStreamToken(env: CfEnv, deployId: string): Promise<string | undefined> {
  const privPem = normalizePem(env.KILN_JWT_PRIVATE_KEY_PEM);
  if (!privPem) return undefined;
  const now = Math.floor(Date.now() / 1000);
  const key = await importPKCS8(privPem, 'EdDSA');
  return new SignJWT({ deployId })
    .setProtectedHeader({ alg: 'EdDSA' })
    .setIssuer('kiln-control-plane')
    .setAudience('kiln-stream')
    .setSubject('anonymous')
    .setJti(crypto.randomUUID())
    .setIssuedAt(now)
    .setExpirationTime(now + STREAM_TOKEN_TTL_SECONDS)
    .sign(key);
}

// ---------------------------------------------------------------------------
// Hono Application (Cloudflare Workers free tier — 100K reqs/day, no CC)
// ---------------------------------------------------------------------------

export function createWorkersApp() {
  const app = new Hono<{ Bindings: CfEnv }>();

  app.use('*', async (c, next) => {
    const originSetting = c.env.CORS_ORIGIN;
    const middleware = cors({
      origin:
        !originSetting || originSetting === '*'
          ? '*'
          : originSetting.split(',').map((s) => s.trim()),
    });
    return middleware(c, next);
  });

  // Never touches Neon Postgres so serverless Postgres stays scaled to zero.
  app.get('/healthz', (c) =>
    c.json({
      status: 'ok',
      service: 'kiln-control-plane-worker',
      timestamp: new Date().toISOString(),
    }),
  );

  // Mode A: enqueue instant_run for pull-based worker via Upstash Redis and wait briefly.
  app.post('/api/run', async (c) => {
    const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? 'unknown';
    const limit = Number(c.env.RUN_RATE_LIMIT_PER_MIN ?? 30);
    const rl = await checkRateLimit(c.env, `run:${ip}`, limit, 60);
    if (!rl.allowed) {
      c.header('Retry-After', String(rl.retryAfterSeconds));
      return c.json({ error: 'Rate limit exceeded', retryAfterSeconds: rl.retryAfterSeconds }, 429);
    }

    const body = await c.req.json().catch(() => null);
    const parsed = RunRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid run request', details: parsed.error.flatten() }, 400);
    }

    const jobId = crypto.randomUUID();
    const job: WorkerJob = { kind: 'instant_run', jobId, request: parsed.data };
    const pushed = await upstashPipeline(c.env, [
      ['RPUSH', 'kiln:jobs:pending', JSON.stringify(job)],
      ['SET', `kiln:job:${jobId}:claimed`, 'pending', 'EX', '90'],
    ]);
    if (!pushed) {
      return c.json({ error: 'Job queue (Upstash Redis) not configured' }, 503);
    }

    const deadline = Date.now() + 20_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 400));
      const res = await upstashPipeline(c.env, [['GET', `kiln:job:${jobId}:result`]]);
      const raw = res?.[0]?.result;
      if (typeof raw === 'string') {
        await upstashPipeline(c.env, [['DEL', `kiln:job:${jobId}:result`]]);
        const outcome = JSON.parse(raw) as z.infer<typeof WorkerResultBodySchema>;
        if (!outcome.ok || !outcome.result) {
          return c.json({ error: outcome.error ?? 'Worker execution failed' }, 502);
        }
        const db = getDb(c.env);
        if (db) {
          await db
            .insert(schema.runMetrics)
            .values({
              id: jobId,
              language: parsed.data.language,
              backend: outcome.result.backend,
              executionMode: outcome.result.executionMode,
              exitReason: outcome.result.exitReason,
              execMs: outcome.result.execMs,
              queueWaitMs: outcome.result.queueWaitMs,
            })
            .catch(() => {});
        }
        return c.json(outcome.result, 200);
      }
    }

    return c.json({ error: 'Timed out waiting for a kiln-worker node to claim the job' }, 504);
  });

  // Pull-based worker claim & result endpoints (Ed25519 JWT + global jti replay cache)
  app.post('/api/worker/claim', async (c) => {
    const auth = await verifyWorkerJwt(c.env, c.req.header('authorization'));
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const out = await upstashPipeline(c.env, [['LPOP', 'kiln:jobs:pending']]);
    const raw = out?.[0]?.result;
    if (typeof raw !== 'string') {
      return c.body(null, 204);
    }
    const job = JSON.parse(raw) as WorkerJob;
    await upstashPipeline(c.env, [['SET', `kiln:job:${job.jobId}:claimed`, 'claimed', 'EX', '300']]);
    return c.json(job, 200);
  });

  app.post('/api/worker/results', async (c) => {
    const auth = await verifyWorkerJwt(c.env, c.req.header('authorization'));
    if (!auth.ok) return c.json({ error: auth.error }, auth.status);

    const parsed = WorkerResultBodySchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.json({ error: 'Invalid worker result payload' }, 400);
    const body = parsed.data;

    await upstashPipeline(c.env, [
      ['SET', `kiln:job:${body.jobId}:result`, JSON.stringify(body), 'EX', '120'],
      ['DEL', `kiln:job:${body.jobId}:claimed`],
    ]);

    const db = getDb(c.env);
    if (db && body.kind === 'start_preview' && body.deployId) {
      await db
        .update(schema.deployments)
        .set({
          status: body.ok ? 'active' : 'failed',
          previewUrl: body.ok ? (body.previewUrl ?? null) : null,
          expiresAt: body.ok && body.expiresAt ? new Date(body.expiresAt) : null,
          errorMessage: body.ok ? null : (body.error ?? 'Failed to start preview container'),
        })
        .where(eq(schema.deployments.id, body.deployId));
    }

    return c.json({ accepted: true }, 200);
  });

  // Mode B: Deployments (Neon-backed + GitHub Actions workflow dispatch)
  app.post('/api/deploy', async (c) => {
    const ip = c.req.header('cf-connecting-ip') ?? c.req.header('x-forwarded-for') ?? 'unknown';
    const limit = Number(c.env.DEPLOY_RATE_LIMIT_PER_HOUR ?? 10);
    const rl = await checkRateLimit(c.env, `deploy:${ip}`, limit, 3600);
    if (!rl.allowed) {
      c.header('Retry-After', String(rl.retryAfterSeconds));
      return c.json({ error: 'Deploy rate limit exceeded' }, 429);
    }

    const parsed = DeployRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'Invalid deploy request', details: parsed.error.flatten() }, 400);
    }

    const { owner, repo, normalizedUrl } = parseGitHubOwnerRepo(parsed.data.repoUrl);
    const slug =
      parsed.data.slug ??
      `${repo.replace(/[^a-z0-9-]/g, '-').slice(0, 20)}-${crypto.randomUUID().slice(0, 6)}`;
    const slugCheck = ValidSlugSchema.safeParse(slug);
    if (!slugCheck.success) {
      return c.json({ error: 'Generated/provided slug is invalid or reserved' }, 400);
    }

    const ghHeaders: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      'User-Agent': 'kiln-control-plane',
    };
    if (c.env.GITHUB_DISPATCH_TOKEN) {
      ghHeaders.Authorization = `Bearer ${c.env.GITHUB_DISPATCH_TOKEN}`;
    }
    const branchRes = await fetch(
      `https://api.github.com/repos/${owner}/${repo}/branches/${encodeURIComponent(parsed.data.branch)}`,
      { headers: ghHeaders },
    );
    if (!branchRes.ok) {
      return c.json({ error: `Failed to resolve GitHub branch (${branchRes.status})` }, 400);
    }
    const branchJson = (await branchRes.json()) as { commit?: { sha?: string } };
    const commitSha = branchJson.commit?.sha;
    if (!commitSha || !/^[a-f0-9]{40}$/.test(commitSha)) {
      return c.json({ error: 'Invalid commit SHA from GitHub API' }, 400);
    }

    const cacheKey = await sha256Hex(`${normalizedUrl}:${commitSha}`);
    const deployId = crypto.randomUUID();
    const db = getDb(c.env);

    if (db) {
      const existing = await db
        .select()
        .from(schema.deployments)
        .where(eq(schema.deployments.cacheKey, cacheKey))
        .limit(1);
      const cached = existing[0];
      if (cached && cached.status === 'active' && cached.previewUrl) {
        return c.json({
          deployId: cached.id,
          slug: cached.slug,
          commitSha,
          cacheHit: true,
          previewUrl: cached.previewUrl,
          hostType: cached.hostType,
        });
      }

      await db.insert(schema.deployments).values({
        id: deployId,
        slug: slugCheck.data,
        repoUrl: normalizedUrl,
        branch: parsed.data.branch,
        commitSha,
        cacheKey,
        hostType: parsed.data.mode === 'static' ? 'static' : 'container',
        status: 'queued',
        logTail: `Queued ${owner}/${repo}@${commitSha.slice(0, 7)}\n`,
      });
    }

    if (c.env.GITHUB_BUILD_REPO && c.env.GITHUB_DISPATCH_TOKEN) {
      const publicUrl = (c.env.PUBLIC_URL ?? new URL(c.req.url).origin).replace(/\/+$/, '');
      const ghRes = await fetch(
        `https://api.github.com/repos/${c.env.GITHUB_BUILD_REPO}/actions/workflows/build-preview.yml/dispatches`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${c.env.GITHUB_DISPATCH_TOKEN}`,
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
            'User-Agent': 'kiln-control-plane',
          },
          body: JSON.stringify({
            ref: 'main',
            inputs: {
              deploy_id: deployId,
              repo_url: parsed.data.repoUrl,
              branch: parsed.data.branch,
              commit_sha: commitSha,
              slug: slugCheck.data,
              mode: parsed.data.mode,
              callback_url: `${publicUrl}/api/deployments/${deployId}/callback`,
            },
          }),
        },
      );
      if (!ghRes.ok) {
        const msg = `GitHub Actions dispatch failed (${ghRes.status})`;
        if (db) {
          await db
            .update(schema.deployments)
            .set({ status: 'failed', errorMessage: msg })
            .where(eq(schema.deployments.id, deployId));
        }
        return c.json({ error: msg }, 502);
      }
      if (db) {
        await db
          .update(schema.deployments)
          .set({ status: 'building' })
          .where(eq(schema.deployments.id, deployId));
      }
    }

    const streamToken = await mintStreamToken(c.env, deployId);
    return c.json({ deployId, slug: slugCheck.data, commitSha, cacheHit: false, streamToken }, 202);
  });

  app.get('/api/deployments', async (c) => {
    const db = getDb(c.env);
    if (!db) return c.json({ deployments: [] });
    const rows = await db
      .select()
      .from(schema.deployments)
      .orderBy(desc(schema.deployments.createdAt))
      .limit(50);
    return c.json({
      deployments: rows.map((r) => ({
        id: r.id,
        slug: r.slug,
        repoUrl: r.repoUrl,
        branch: r.branch,
        commitSha: r.commitSha,
        hostType: r.hostType,
        status: r.status,
        previewUrl: r.previewUrl ?? undefined,
        createdAt: r.createdAt.toISOString(),
        expiresAt: r.expiresAt?.toISOString(),
      })),
    });
  });

  app.get('/api/deployments/:id', async (c) => {
    const db = getDb(c.env);
    if (!db) return c.json({ error: 'Database not configured' }, 503);
    const rows = await db
      .select()
      .from(schema.deployments)
      .where(eq(schema.deployments.id, c.req.param('id')))
      .limit(1);
    if (!rows[0]) return c.json({ error: 'Deployment not found' }, 404);
    return c.json(rows[0]);
  });

  app.get('/api/deployments/:id/events', async (c) => {
    const deployId = c.req.param('id');
    const db = getDb(c.env);
    if (!db) return c.json({ error: 'Database not configured' }, 503);

    const rows = await db
      .select()
      .from(schema.deployments)
      .where(eq(schema.deployments.id, deployId))
      .limit(1);
    const dep = rows[0];
    if (!dep) return c.json({ error: 'Deployment not found' }, 404);

    const events: DeployEvent[] = [
      {
        type: 'status',
        deployId,
        status: dep.status as Extract<DeployEvent, { type: 'status' }>['status'],
        timestamp: dep.createdAt.toISOString(),
        message: dep.logTail || undefined,
      },
    ];
    if (dep.status === 'active' && dep.previewUrl) {
      events.push({
        type: 'ready',
        deployId,
        previewUrl: dep.previewUrl,
        hostType: dep.hostType as 'static' | 'container',
        commitSha: dep.commitSha,
        expiresAt: (dep.expiresAt ?? new Date(Date.now() + 3600_000)).toISOString(),
        cacheHit: false,
      });
    } else if (dep.status === 'failed' && dep.errorMessage) {
      events.push({ type: 'error', deployId, code: 'FAILED', message: dep.errorMessage });
    }

    const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('');
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
      },
    });
  });

  app.post('/api/deployments/:id/callback', async (c) => {
    const secret = c.env.KILN_CALLBACK_SECRET;
    if (!secret) return c.json({ error: 'Callback secret not configured' }, 503);

    const rawBody = await c.req.text();
    const okSig = await verifyHmacSha256(secret, rawBody, c.req.header('x-kiln-signature'));
    if (!okSig) return c.json({ error: 'Invalid callback signature' }, 401);

    const parsed = BuildCallbackSchema.safeParse(JSON.parse(rawBody || '{}'));
    if (!parsed.success) return c.json({ error: 'Invalid callback payload' }, 400);
    const data = parsed.data;
    const db = getDb(c.env);

    if (!data.ok) {
      if (db) {
        await db
          .update(schema.deployments)
          .set({ status: 'failed', errorMessage: data.error ?? 'Preview build failed' })
          .where(eq(schema.deployments.id, data.deployId));
      }
      return c.json({ received: true });
    }

    if (data.hostType === 'static' && data.staticUrl) {
      if (db) {
        await db
          .update(schema.deployments)
          .set({
            status: 'active',
            hostType: 'static',
            previewUrl: data.staticUrl,
            expiresAt: new Date(Date.now() + 24 * 60 * 60_000),
          })
          .where(eq(schema.deployments.id, data.deployId));
      }
      return c.json({ received: true });
    }

    if (data.hostType === 'container' && data.imageDigest) {
      const job: WorkerJob = {
        kind: 'start_preview',
        jobId: crypto.randomUUID(),
        deployId: data.deployId,
        slug: data.slug,
        commitSha: data.commitSha,
        imageDigest: data.imageDigest,
        port: data.detectedPort,
      };
      await upstashPipeline(c.env, [['RPUSH', 'kiln:jobs:pending', JSON.stringify(job)]]);
      if (db) {
        await db
          .update(schema.deployments)
          .set({ status: 'pulling', imageDigest: data.imageDigest })
          .where(eq(schema.deployments.id, data.deployId));
      }
      return c.json({ received: true });
    }

    return c.json({ error: 'Missing staticUrl or imageDigest in callback' }, 400);
  });

  app.delete('/api/deployments/:id', async (c) => {
    const db = getDb(c.env);
    if (!db) return c.json({ error: 'Database not configured' }, 503);
    const id = c.req.param('id');
    const rows = await db
      .select()
      .from(schema.deployments)
      .where(eq(schema.deployments.id, id))
      .limit(1);
    const dep = rows[0];
    if (!dep) return c.json({ error: 'Deployment not found' }, 404);

    if (dep.hostType === 'container') {
      const job: WorkerJob = {
        kind: 'stop_preview',
        jobId: crypto.randomUUID(),
        deployId: dep.id,
        slug: dep.slug,
        reason: 'user_deleted',
      };
      await upstashPipeline(c.env, [['RPUSH', 'kiln:jobs:pending', JSON.stringify(job)]]);
    }
    await db.update(schema.deployments).set({ status: 'deleted' }).where(eq(schema.deployments.id, id));
    return c.json({ deleted: true, deployId: id });
  });

  // Snippets CRUD (Neon Postgres)
  app.get('/api/snippets', async (c) => {
    const db = getDb(c.env);
    if (!db) return c.json({ snippets: [] });
    const rows = await db
      .select()
      .from(schema.snippets)
      .orderBy(desc(schema.snippets.createdAt))
      .limit(100);
    return c.json({
      snippets: rows.map((r) => ({
        id: r.id,
        title: r.title,
        language: r.language,
        code: r.code,
        createdAt: r.createdAt.toISOString(),
      })),
    });
  });

  app.post('/api/snippets', async (c) => {
    const parsed = CreateSnippetSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: 'Invalid snippet', details: parsed.error.flatten() }, 400);
    }
    const db = getDb(c.env);
    if (!db) return c.json({ error: 'Database not configured' }, 503);

    const now = new Date();
    const id = crypto.randomUUID();
    await db.insert(schema.snippets).values({
      id,
      title: parsed.data.title,
      language: parsed.data.language,
      code: parsed.data.code,
      createdAt: now,
      updatedAt: now,
    });
    return c.json(
      { id, title: parsed.data.title, language: parsed.data.language, code: parsed.data.code, createdAt: now.toISOString() },
      201,
    );
  });

  app.delete('/api/snippets/:id', async (c) => {
    const db = getDb(c.env);
    if (!db) return c.json({ error: 'Database not configured' }, 503);
    const deleted = await db
      .delete(schema.snippets)
      .where(eq(schema.snippets.id, c.req.param('id')))
      .returning({ id: schema.snippets.id });
    if (deleted.length === 0) return c.json({ error: 'Snippet not found' }, 404);
    return c.json({ deleted: true });
  });

  return app;
}

export default createWorkersApp();
