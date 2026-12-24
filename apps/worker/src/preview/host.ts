import type Docker from 'dockerode';
import type { Logger } from 'pino';
import {
  KILN_LABELS,
  PREVIEW_HARD_TTL_MS,
  ValidSlugSchema,
  type PreviewIngress,
  type SandboxRuntimeMode,
  type WorkerProfileCaps,
} from '@kiln/shared';
import { buildPreviewHostConfig, buildPreviewLabels } from '../instant/host-config.js';
import type { ImagePuller } from './image-puller.js';
import type { CaddyLogTailer } from './log-tailer.js';
import type { PreviewNetworkManager } from './network-manager.js';

export type ManagedPreviewState = 'starting' | 'active' | 'reaping';

export interface ManagedPreviewRecord {
  readonly deployId: string;
  readonly slug: string;
  readonly commitSha: string;
  readonly containerId: string;
  readonly containerName: string;
  readonly networkName: string;
  readonly internalTargetUrl: string;
  readonly publicUrl: string;
  readonly createdAtMs: number;
  readonly expiresAtMs: number;
  lastActiveAtMs: number;
  state: ManagedPreviewState;
}

export interface StartPreviewParams {
  readonly deployId: string;
  readonly slug: string;
  readonly commitSha: string;
  readonly imageDigest: string;
  readonly port: number;
  readonly env?: Record<string, string>;
}

/**
 * Full-stack container preview host using digest-pinned GHCR images, gVisor isolation,
 * per-preview Docker bridge networks (zero host ports), and pluggable PreviewIngress.
 */
export class ContainerPreviewHost {
  private readonly records = new Map<string, ManagedPreviewRecord>();

  constructor(
    private readonly docker: Docker,
    private readonly caps: WorkerProfileCaps,
    private readonly runtimeMode: SandboxRuntimeMode,
    private readonly imagePuller: ImagePuller,
    private readonly networkManager: PreviewNetworkManager,
    private readonly ingress: PreviewIngress,
    private readonly logTailer: CaddyLogTailer,
    private readonly logger: Logger,
  ) {}

  async startPreview(params: StartPreviewParams): Promise<ManagedPreviewRecord> {
    const slug = ValidSlugSchema.parse(params.slug);

    if (this.records.has(slug)) {
      await this.stopPreview(slug, 'redeploy');
    }
    if (this.records.size >= this.caps.maxLivePreviews) {
      throw new Error(`Preview capacity reached (${this.caps.maxLivePreviews} active previews)`);
    }

    await this.imagePuller.pullByDigest(params.imageDigest);

    const networkName = await this.networkManager.ensureNetwork(slug, params.deployId);
    const containerName = `kiln-preview-${slug}`;
    const createdAtMs = Date.now();
    const expiresAtMs = createdAtMs + PREVIEW_HARD_TTL_MS;
    const expiresAtIso = new Date(expiresAtMs).toISOString();

    const envList = params.env
      ? Object.entries(params.env).map(([k, v]) => `${k}=${v}`)
      : [];

    const container = await this.docker.createContainer({
      name: containerName,
      Image: params.imageDigest,
      Env: envList,
      Labels: buildPreviewLabels({
        slug,
        deployId: params.deployId,
        commitSha: params.commitSha,
        expiresAt: expiresAtIso,
      }),
      HostConfig: buildPreviewHostConfig(this.caps, this.runtimeMode, networkName),
    });

    try {
      await container.start();
      await this.networkManager.attachCaddy(networkName);

      const internalTargetUrl = `http://${containerName}:${params.port}`;
      const route = await this.ingress.register(slug, internalTargetUrl);

      const record: ManagedPreviewRecord = {
        deployId: params.deployId,
        slug,
        commitSha: params.commitSha,
        containerId: container.id,
        containerName,
        networkName,
        internalTargetUrl,
        publicUrl: route.publicUrl,
        createdAtMs,
        expiresAtMs,
        lastActiveAtMs: createdAtMs,
        state: 'active',
      };
      this.records.set(slug, record);
      this.logTailer.touch(slug, createdAtMs);
      return record;
    } catch (err) {
      // Roll back cleanly on any startup/ingress failure.
      await this.ingress.remove(slug).catch(() => {});
      await container.kill().catch(() => {});
      await container.remove({ force: true }).catch(() => {});
      await this.networkManager.removeNetwork(slug).catch(() => {});
      throw err;
    }
  }

  /**
   * Transitions a preview to 'reaping' atomically before tearing down route,
   * container, and network. Prevents double-delete races with active redeploys.
   */
  async stopPreview(slug: string, reason: string): Promise<boolean> {
    const record = this.records.get(slug);
    if (!record || record.state === 'reaping') return false;
    record.state = 'reaping';

    try {
      await this.ingress.remove(slug).catch((err) => {
        this.logger.warn({ err, slug }, 'Ingress removal warning during teardown');
      });

      const container = this.docker.getContainer(record.containerId);
      await container.kill().catch(() => {});
      await container.remove({ force: true }).catch(() => {});
      await this.networkManager.removeNetwork(slug).catch(() => {});

      this.logTailer.delete(slug);
      this.records.delete(slug);
      this.logger.info({ slug, deployId: record.deployId, reason }, 'Preview torn down');
      return true;
    } catch (err) {
      this.logger.error({ err, slug }, 'Preview teardown failed');
      this.records.delete(slug);
      return false;
    }
  }

  listRecords(): ManagedPreviewRecord[] {
    // Sync latest access timestamps from in-worker log tailer.
    for (const record of this.records.values()) {
      const seen = this.logTailer.getLastActive(record.slug);
      if (seen !== undefined && seen > record.lastActiveAtMs) {
        record.lastActiveAtMs = seen;
      }
    }
    return [...this.records.values()];
  }

  activeCount(): number {
    return this.records.size;
  }

  async restoreFromRunningContainers(): Promise<void> {
    const running = await this.docker.listContainers({
      all: false,
      filters: {
        label: [
          `${KILN_LABELS.managedBy}=${KILN_LABELS.managedByValue}`,
          `${KILN_LABELS.mode}=preview`,
        ],
      },
    });

    const activeRoutes: { slug: string; internalTargetUrl: string }[] = [];
    for (const info of running) {
      const slug = info.Labels[KILN_LABELS.slug];
      if (!slug || this.records.has(slug)) continue;
      const internalTargetUrl = `http://kiln-preview-${slug}:3000`;
      activeRoutes.push({ slug, internalTargetUrl });
    }

    if (activeRoutes.length > 0 && this.ingress.reconcile) {
      await this.ingress.reconcile(activeRoutes);
    }
  }

  async stopAll(): Promise<void> {
    const slugs = [...this.records.keys()];
    await Promise.allSettled(slugs.map((slug) => this.stopPreview(slug, 'shutdown')));
  }
}
