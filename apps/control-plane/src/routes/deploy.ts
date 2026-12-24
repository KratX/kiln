import { createHash, createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  DeployRequestSchema,
  ImageDigestRefSchema,
  ValidSlugSchema,
  parseGitHubOwnerRepo,
} from '@kiln/shared';
import { dispatchGitHubPreviewBuild } from '../adapters/github-builder.js';
import type { ControlPlaneConfig } from '../config.js';
import type { DeploymentStore } from '../lib/event-bus.js';
import type { WorkerJobQueue } from '../lib/job-queue.js';
import { AuthError, mintStreamToken, type WorkerAuthVerifier } from '../lib/jwt.js';
import type { RateLimiter } from '../lib/rate-limit.js';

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

export interface DeployRouteDeps {
  readonly config: ControlPlaneConfig;
  readonly store: DeploymentStore;
  readonly jobQueue: WorkerJobQueue;
  readonly rateLimiter: RateLimiter;
  readonly auth: WorkerAuthVerifier;
  readonly fetchFn?: typeof fetch;
}

export function registerDeployRoutes(app: FastifyInstance, deps: DeployRouteDeps): void {
  const fetchFn = deps.fetchFn ?? fetch;

  app.post('/api/deploy', async (req, reply) => {
    const ip = req.ip || 'unknown';
    const rl = await deps.rateLimiter.check(`deploy:${ip}`, deps.config.deployRateLimitPerHour, 3600);
    if (!rl.allowed) {
      reply.header('Retry-After', String(rl.retryAfterSeconds));
      return reply.code(429).send({ error: 'Deploy rate limit exceeded' });
    }

    const parsed = DeployRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid deploy request', details: parsed.error.flatten() });
    }

    const { owner, repo, normalizedUrl } = parseGitHubOwnerRepo(parsed.data.repoUrl);
    const slug = parsed.data.slug ?? `${repo.replace(/[^a-z0-9-]/g, '-').slice(0, 20)}-${randomUUID().slice(0, 6)}`;
    const slugCheck = ValidSlugSchema.safeParse(slug);
    if (!slugCheck.success) {
      return reply.code(400).send({ error: 'Generated/provided slug is invalid or reserved' });
    }

    // Resolve commit SHA via GitHub API (falls back to deterministic placeholder only if API unconfigured? No, fail fast!).
    let commitSha: string;
    try {
      const res = await fetchFn(
        `https://api.github.com/repos/${owner}/${repo}/branches/${encodeURIComponent(parsed.data.branch)}`,
        {
          headers: {
            Accept: 'application/vnd.github+json',
            'User-Agent': 'kiln-control-plane',
          },
        },
      );
      if (!res.ok) {
        return reply.code(400).send({ error: `Failed to resolve GitHub branch (${res.status})` });
      }
      const json = (await res.json()) as { commit?: { sha?: string } };
      if (!json.commit?.sha || !/^[a-f0-9]{40}$/.test(json.commit.sha)) {
        return reply.code(400).send({ error: 'Invalid commit SHA from GitHub API' });
      }
      commitSha = json.commit.sha;
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : 'GitHub preflight failed',
      });
    }

    const cacheKey = createHash('sha256').update(`${normalizedUrl}:${commitSha}`).digest('hex');
    const cached = deps.store.findByCacheKey(cacheKey);
    const deployId = randomUUID();
    const nowIso = new Date().toISOString();

    if (cached && cached.previewUrl) {
      deps.store.create({
        ...cached,
        id: deployId,
        createdAt: nowIso,
      });
      deps.store.emit(deployId, {
        type: 'ready',
        deployId,
        previewUrl: cached.previewUrl,
        hostType: cached.hostType,
        commitSha,
        expiresAt: cached.expiresAt ?? new Date(Date.now() + 60 * 60_000).toISOString(),
        cacheHit: true,
      });
      return reply.code(200).send({
        deployId,
        slug: cached.slug,
        commitSha,
        cacheHit: true,
        previewUrl: cached.previewUrl,
        hostType: cached.hostType,
      });
    }

    deps.store.create({
      id: deployId,
      slug: slugCheck.data,
      repoUrl: normalizedUrl,
      branch: parsed.data.branch,
      commitSha,
      cacheKey,
      hostType: parsed.data.mode === 'static' ? 'static' : 'container',
      status: 'queued',
      logTail: '',
      logTruncated: false,
      createdAt: nowIso,
    });

    deps.store.emit(deployId, {
      type: 'status',
      deployId,
      status: 'queued',
      timestamp: nowIso,
      message: `Queued ${owner}/${repo}@${commitSha.slice(0, 7)}`,
    });

    if (deps.config.githubBuildRepo && deps.config.githubDispatchToken) {
      try {
        await dispatchGitHubPreviewBuild(
          {
            buildRepo: deps.config.githubBuildRepo,
            token: deps.config.githubDispatchToken,
            callbackUrl: `${deps.config.publicUrl}/api/deployments/${deployId}/callback`,
            fetchFn,
          },
          {
            deployId,
            request: parsed.data,
            commitSha,
            slug: slugCheck.data,
          },
        );
        deps.store.emit(deployId, {
          type: 'status',
          deployId,
          status: 'building',
          timestamp: new Date().toISOString(),
          message: 'Dispatched GitHub Actions build workflow',
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to dispatch build';
        deps.store.emit(deployId, { type: 'error', deployId, code: 'DISPATCH_FAILED', message });
        return reply.code(502).send({ error: message });
      }
    }

    const streamToken = deps.config.jwtPrivateKeyPem
      ? await mintStreamToken(deps.config.jwtPrivateKeyPem, deployId)
      : undefined;

    return reply.code(202).send({
      deployId,
      slug: slugCheck.data,
      commitSha,
      cacheHit: false,
      streamToken,
    });
  });

  app.get('/api/deployments', async () => ({ deployments: deps.store.list() }));

  app.get<{ Params: { id: string } }>('/api/deployments/:id', async (req, reply) => {
    const dep = deps.store.get(req.params.id);
    if (!dep) return reply.code(404).send({ error: 'Deployment not found' });
    return dep;
  });

  app.get<{ Params: { id: string }; Querystring: { token?: string } }>(
    '/api/deployments/:id/events',
    async (req, reply) => {
      const dep = deps.store.get(req.params.id);
      if (!dep) return reply.code(404).send({ error: 'Deployment not found' });

      if (deps.config.jwtPublicKeyPem) {
        try {
          await deps.auth.verifyStreamToken(req.query.token, req.params.id);
        } catch (err) {
          const code = err instanceof AuthError ? err.statusCode : 401;
          return reply.code(code).send({ error: err instanceof Error ? err.message : 'Unauthorized' });
        }
      }

      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
      });

      const unsubscribe = deps.store.subscribe(req.params.id, (event) => {
        reply.raw.write(`data: ${JSON.stringify(event)}\n\n`);
      });

      req.raw.on('close', () => {
        unsubscribe();
      });
    },
  );

  app.post<{ Params: { id: string } }>('/api/deployments/:id/callback', async (req, reply) => {
    const secret = deps.config.callbackSecret;
    if (!secret) {
      return reply.code(503).send({ error: 'Callback secret not configured' });
    }
    const rawBody = JSON.stringify(req.body ?? {});
    const sigHeader = req.headers['x-kiln-signature'];
    const expected = `sha256=${createHmac('sha256', secret).update(rawBody).digest('hex')}`;
    if (
      typeof sigHeader !== 'string' ||
      sigHeader.length !== expected.length ||
      !timingSafeEqual(Buffer.from(sigHeader), Buffer.from(expected))
    ) {
      return reply.code(401).send({ error: 'Invalid callback signature' });
    }

    const parsed = BuildCallbackSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid callback payload' });
    }
    const data = parsed.data;
    if (!deps.store.get(data.deployId)) {
      return reply.code(404).send({ error: 'Unknown deployment' });
    }

    if (!data.ok) {
      deps.store.emit(data.deployId, {
        type: 'error',
        deployId: data.deployId,
        code: 'BUILD_FAILED',
        message: data.error ?? 'Preview build failed',
      });
      return reply.code(200).send({ received: true });
    }

    if (data.hostType === 'static' && data.staticUrl) {
      deps.store.emit(data.deployId, {
        type: 'ready',
        deployId: data.deployId,
        previewUrl: data.staticUrl,
        hostType: 'static',
        commitSha: data.commitSha,
        expiresAt: new Date(Date.now() + 24 * 60 * 60_000).toISOString(),
        cacheHit: false,
      });
      return reply.code(200).send({ received: true });
    }

    if (data.hostType === 'container' && data.imageDigest) {
      deps.store.emit(data.deployId, {
        type: 'status',
        deployId: data.deployId,
        status: 'pulling',
        timestamp: new Date().toISOString(),
        message: 'Dispatching digest-pinned image to kiln-worker',
      });
      deps.jobQueue.enqueue({
        kind: 'start_preview',
        jobId: randomUUID(),
        deployId: data.deployId,
        slug: data.slug,
        commitSha: data.commitSha,
        imageDigest: data.imageDigest,
        port: data.detectedPort,
      });
      return reply.code(200).send({ received: true });
    }

    return reply.code(400).send({ error: 'Missing staticUrl or imageDigest in callback' });
  });

  app.delete<{ Params: { id: string } }>('/api/deployments/:id', async (req, reply) => {
    const dep = deps.store.get(req.params.id);
    if (!dep) return reply.code(404).send({ error: 'Deployment not found' });

    if (dep.hostType === 'container') {
      deps.jobQueue.enqueue({
        kind: 'stop_preview',
        jobId: randomUUID(),
        deployId: dep.id,
        slug: dep.slug,
        reason: 'user_deleted',
      });
    }
    deps.store.emit(dep.id, { type: 'closed', deployId: dep.id, reason: 'user_deleted' });
    return reply.code(200).send({ deleted: true, deployId: dep.id });
  });
}
