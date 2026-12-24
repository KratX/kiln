import cors from '@fastify/cors';
import Fastify, { type FastifyInstance } from 'fastify';
import type { ControlPlaneConfig } from './config.js';
import { DeploymentStore } from './lib/event-bus.js';
import { WorkerJobQueue } from './lib/job-queue.js';
import { WorkerAuthVerifier } from './lib/jwt.js';
import { createRateLimiter } from './lib/rate-limit.js';
import { registerDeployRoutes } from './routes/deploy.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerRunRoutes } from './routes/run.js';
import { registerSnippetRoutes } from './routes/snippets.js';
import { registerWorkerRoutes } from './routes/worker.js';

export interface ServerContext {
  readonly app: FastifyInstance;
  readonly store: DeploymentStore;
  readonly jobQueue: WorkerJobQueue;
}

export async function createControlPlaneServer(
  config: ControlPlaneConfig,
  fetchFn?: typeof fetch,
): Promise<ServerContext> {
  const app = Fastify({
    logger: config.nodeEnv !== 'test',
    bodyLimit: 256 * 1024, // 256 KB max JSON payload
  });

  await app.register(cors, {
    origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',').map((s) => s.trim()),
  });

  const store = new DeploymentStore();
  const jobQueue = new WorkerJobQueue();
  const rateLimiter = createRateLimiter(config.upstashUrl, config.upstashToken);
  const auth = new WorkerAuthVerifier(config.jwtPublicKeyPem);

  registerHealthRoutes(app);
  registerRunRoutes(app, { config, jobQueue, rateLimiter });
  registerDeployRoutes(app, { config, store, jobQueue, rateLimiter, auth, fetchFn });
  registerWorkerRoutes(app, { auth, jobQueue, store });
  registerSnippetRoutes(app);

  return { app, store, jobQueue };
}
