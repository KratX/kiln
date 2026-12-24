import os from 'node:os';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Logger } from 'pino';
import type { WorkerStatusSnapshot } from '@kiln/shared';
import type { WorkerConfig } from './config.js';
import type { WarmPoolManager } from './instant/pool-manager.js';
import type { ContainerPreviewHost } from './preview/host.js';
import type { ImagePuller } from './preview/image-puller.js';
import type { WorkerPullLoop } from './pull-loop.js';

export interface StatusServerDeps {
  readonly config: WorkerConfig;
  readonly pool: WarmPoolManager;
  readonly previewHost: ContainerPreviewHost;
  readonly imagePuller: ImagePuller;
  readonly pullLoop: WorkerPullLoop;
  readonly logger: Logger;
}

export function createStatusServer(deps: StatusServerDeps): FastifyInstance {
  const startedAt = Date.now();
  const app = Fastify({ logger: false });

  app.get('/healthz', async () => ({ status: 'ok', workerId: deps.config.workerId }));

  app.get('/internal/status', async (): Promise<WorkerStatusSnapshot> => {
    const poolStats = deps.pool.getStats();
    const diskUsedPercent = await deps.imagePuller.getDiskUsedPercent();
    return {
      workerId: deps.config.workerId,
      profile: deps.config.profileId,
      runtimeMode: deps.config.runtimeMode,
      ingressMode: deps.config.ingressMode,
      uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
      freeMemoryBytes: os.freemem(),
      diskUsedPercent: Math.round(diskUsedPercent * 10) / 10,
      warmPoolByLang: poolStats.warmPoolByLang,
      pendingTeardowns: poolStats.pendingTeardowns,
      activePreviews: deps.previewHost.activeCount(),
      activeBuilds: 0,
      queueDepth: deps.pullLoop.getQueueDepth(),
      timestamp: new Date().toISOString(),
    };
  });

  return app;
}
