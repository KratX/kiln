import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { RunRequestSchema } from '@kiln/shared';
import type { ControlPlaneConfig } from '../config.js';
import type { WorkerJobQueue } from '../lib/job-queue.js';
import type { RateLimiter } from '../lib/rate-limit.js';

export interface RunRouteDeps {
  readonly config: ControlPlaneConfig;
  readonly jobQueue: WorkerJobQueue;
  readonly rateLimiter: RateLimiter;
}

export function registerRunRoutes(app: FastifyInstance, deps: RunRouteDeps): void {
  app.post('/api/run', async (req, reply) => {
    const ip = req.ip || 'unknown';
    const rl = await deps.rateLimiter.check(`run:${ip}`, deps.config.runRateLimitPerMin, 60);
    if (!rl.allowed) {
      reply.header('Retry-After', String(rl.retryAfterSeconds));
      return reply.code(429).send({ error: 'Rate limit exceeded', retryAfterSeconds: rl.retryAfterSeconds });
    }

    const parsed = RunRequestSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Invalid run request', details: parsed.error.flatten() });
    }

    const jobId = randomUUID();
    const waitPromise = deps.jobQueue.waitForResult(jobId, deps.config.runTimeoutWaitMs);
    deps.jobQueue.enqueue({
      kind: 'instant_run',
      jobId,
      request: parsed.data,
    });

    try {
      const outcome = await waitPromise;
      if (!outcome.ok || !outcome.result) {
        return reply.code(502).send({ error: outcome.error ?? 'Worker execution failed' });
      }
      return reply.code(200).send(outcome.result);
    } catch (err) {
      return reply.code(504).send({
        error: err instanceof Error ? err.message : 'No worker claimed the job in time',
      });
    }
  });
}
