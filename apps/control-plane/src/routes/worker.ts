import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { RunResultSchema } from '@kiln/shared';
import type { DeploymentStore } from '../lib/event-bus.js';
import type { WorkerJobQueue } from '../lib/job-queue.js';
import { AuthError, type WorkerAuthVerifier } from '../lib/jwt.js';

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

export interface WorkerRouteDeps {
  readonly auth: WorkerAuthVerifier;
  readonly jobQueue: WorkerJobQueue;
  readonly store: DeploymentStore;
}

export function registerWorkerRoutes(app: FastifyInstance, deps: WorkerRouteDeps): void {
  const verify = async (authHeader: string | undefined) => {
    return deps.auth.verifyWorkerBearer(authHeader);
  };

  app.post('/api/worker/claim', async (req, reply) => {
    try {
      await verify(req.headers.authorization);
    } catch (err) {
      const code = err instanceof AuthError ? err.statusCode : 401;
      return reply.code(code).send({ error: err instanceof Error ? err.message : 'Unauthorized' });
    }

    const job = deps.jobQueue.claimNext();
    if (!job) {
      return reply.code(204).send();
    }
    return reply.code(200).send(job);
  });

  app.post('/api/worker/results', async (req, reply) => {
    try {
      await verify(req.headers.authorization);
    } catch (err) {
      const code = err instanceof AuthError ? err.statusCode : 401;
      return reply.code(code).send({ error: err instanceof Error ? err.message : 'Unauthorized' });
    }

    const parsed = WorkerResultBodySchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid worker result payload' });
    }
    const body = parsed.data;
    const accepted = deps.jobQueue.complete(body);

    if (body.kind === 'start_preview' && body.deployId) {
      const dep = deps.store.get(body.deployId);
      if (dep) {
        if (body.ok && body.previewUrl && body.expiresAt) {
          deps.store.emit(body.deployId, {
            type: 'ready',
            deployId: body.deployId,
            previewUrl: body.previewUrl,
            hostType: 'container',
            commitSha: dep.commitSha,
            expiresAt: body.expiresAt,
            cacheHit: false,
          });
        } else {
          deps.store.emit(body.deployId, {
            type: 'error',
            deployId: body.deployId,
            code: 'PREVIEW_START_FAILED',
            message: body.error ?? 'Failed to start preview container',
          });
        }
      }
    }

    return reply.code(accepted ? 200 : 409).send({ accepted });
  });
}
