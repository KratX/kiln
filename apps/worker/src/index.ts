import Docker from 'dockerode';
import pino from 'pino';
import { loadWorkerConfig } from './config.js';
import { DockerCodeRunner } from './instant/executor.js';
import { WarmPoolManager } from './instant/pool-manager.js';
import { ContainerPreviewHost } from './preview/host.js';
import { ImagePuller } from './preview/image-puller.js';
import { createPreviewIngress } from './preview/ingress/index.js';
import { CaddyLogTailer } from './preview/log-tailer.js';
import { PreviewNetworkManager } from './preview/network-manager.js';
import { WorkerPullLoop } from './pull-loop.js';
import { KilnReaper } from './reaper.js';
import { createStatusServer } from './status.js';

async function main(): Promise<void> {
  const config = loadWorkerConfig();
  const logger = pino({
    level: config.nodeEnv === 'production' ? 'info' : 'debug',
    base: { service: 'kiln-worker', workerId: config.workerId },
  });

  const docker = new Docker({ socketPath: config.dockerSocketPath });
  const pool = new WarmPoolManager(docker, config.profileId, config.runtimeMode, logger);
  const codeRunner = new DockerCodeRunner(docker, pool, config.runtimeMode);
  const imagePuller = new ImagePuller({
    docker,
    logger,
    ghcrUsername: config.ghcrUsername,
    ghcrToken: config.ghcrToken,
  });
  const networkManager = new PreviewNetworkManager(docker, config.caddyContainerName, logger);
  const ingress = createPreviewIngress(config, logger);
  const activeDomain =
    config.ingressMode === 'caddy-duckdns' ? config.duckDnsDomain : config.cfTunnelBaseDomain;
  const logTailer = new CaddyLogTailer(config.caddyAccessLogPath, activeDomain, logger);
  const previewHost = new ContainerPreviewHost(
    docker,
    config.caps,
    config.runtimeMode,
    imagePuller,
    networkManager,
    ingress,
    logTailer,
    logger,
  );
  const reaper = new KilnReaper(docker, previewHost, networkManager, logger);
  const pullLoop = new WorkerPullLoop(config, codeRunner, previewHost, logger);
  const statusServer = createStatusServer({
    config,
    pool,
    previewHost,
    imagePuller,
    pullLoop,
    logger,
  });

  // Startup orphan reconciliation before accepting work.
  await reaper.reconcileOnStartup().catch((err) => {
    logger.warn({ err }, 'Startup orphan reconciliation skipped (Docker may not be running)');
  });

  logTailer.start();
  reaper.start();
  void pool.warmAll();
  pullLoop.start();

  await statusServer.listen({ host: config.statusHost, port: config.statusPort });
  logger.info(
    {
      profile: config.profileId,
      runtimeMode: config.runtimeMode,
      ingressMode: config.ingressMode,
      statusUrl: `http://${config.statusHost}:${config.statusPort}`,
    },
    'kiln-worker started',
  );

  const shutdown = async (signal: string): Promise<void> => {
    logger.info({ signal }, 'Shutting down kiln-worker');
    pullLoop.stop();
    reaper.stop();
    logTailer.stop();
    await statusServer.close().catch(() => {});
    await Promise.allSettled([pool.destroyAll(), previewHost.stopAll()]);
    process.exit(0);
  };

  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
