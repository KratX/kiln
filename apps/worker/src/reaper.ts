import type Docker from 'dockerode';
import type { Logger } from 'pino';
import {
  KILN_LABELS,
  PREVIEW_HARD_TTL_MS,
  PREVIEW_IDLE_TTL_MS,
  REAPER_INTERVAL_MS,
} from '@kiln/shared';
import type { ContainerPreviewHost } from './preview/host.js';
import type { PreviewNetworkManager } from './preview/network-manager.js';

export interface ReaperSweepResult {
  readonly reapedSlugs: string[];
}

/**
 * In-memory lifecycle reaper (zero Upstash Redis / Neon Postgres polling).
 * Enforces both 15m idle TTL and 60m hard TTL, plus startup orphan reconciliation.
 */
export class KilnReaper {
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly docker: Docker,
    private readonly previewHost: ContainerPreviewHost,
    private readonly networkManager: PreviewNetworkManager,
    private readonly logger: Logger,
    private readonly idleTtlMs = PREVIEW_IDLE_TTL_MS,
    private readonly hardTtlMs = PREVIEW_HARD_TTL_MS,
  ) {}

  start(intervalMs = REAPER_INTERVAL_MS): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.sweepOnce();
    }, intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  async sweepOnce(nowMs = Date.now()): Promise<ReaperSweepResult> {
    const reapedSlugs: string[] = [];
    for (const record of this.previewHost.listRecords()) {
      if (record.state !== 'active') continue;
      const idleMs = nowMs - record.lastActiveAtMs;
      const ageMs = nowMs - record.createdAtMs;

      if (ageMs >= this.hardTtlMs || nowMs >= record.expiresAtMs) {
        if (await this.previewHost.stopPreview(record.slug, 'hard_ttl')) {
          reapedSlugs.push(record.slug);
        }
      } else if (idleMs >= this.idleTtlMs) {
        if (await this.previewHost.stopPreview(record.slug, 'idle_timeout')) {
          reapedSlugs.push(record.slug);
        }
      }
    }
    return { reapedSlugs };
  }

  /**
   * Reconciles orphaned labeled containers & preview networks left behind after a crash/SIGKILL.
   */
  async reconcileOnStartup(): Promise<{ removedContainers: number; removedNetworks: number }> {
    let removedContainers = 0;
    let removedNetworks = 0;

    // 1. Remove any stale instant containers from previous crashes.
    const staleInstant = await this.docker.listContainers({
      all: true,
      filters: {
        label: [
          `${KILN_LABELS.managedBy}=${KILN_LABELS.managedByValue}`,
          `${KILN_LABELS.mode}=instant`,
        ],
      },
    });
    for (const info of staleInstant) {
      try {
        await this.docker.getContainer(info.Id).remove({ force: true });
        removedContainers += 1;
      } catch (err) {
        this.logger.debug({ err, id: info.Id }, 'Stale instant container cleanup skipped');
      }
    }

    // 2. Remove exited/expired preview containers; restore still-valid routes.
    const previewContainers = await this.docker.listContainers({
      all: true,
      filters: {
        label: [
          `${KILN_LABELS.managedBy}=${KILN_LABELS.managedByValue}`,
          `${KILN_LABELS.mode}=preview`,
        ],
      },
    });
    const nowMs = Date.now();
    const activeSlugs = new Set<string>();
    for (const info of previewContainers) {
      const expiresAt = Date.parse(info.Labels[KILN_LABELS.expiresAt] ?? '');
      const isExpired = Number.isNaN(expiresAt) || expiresAt <= nowMs;
      if (info.State !== 'running' || isExpired) {
        try {
          await this.docker.getContainer(info.Id).remove({ force: true });
          removedContainers += 1;
        } catch (err) {
          this.logger.debug({ err, id: info.Id }, 'Expired preview cleanup skipped');
        }
      } else {
        const slug = info.Labels[KILN_LABELS.slug];
        if (slug) activeSlugs.add(slug);
      }
    }

    // 3. Reconcile ingress routes for surviving running previews.
    await this.previewHost.restoreFromRunningContainers();

    // 4. Remove orphaned preview networks with no surviving preview slug.
    const networks = await this.networkManager.listKilnPreviewNetworks();
    for (const net of networks) {
      const slug = net.Labels?.[KILN_LABELS.slug];
      if (!slug || !activeSlugs.has(slug)) {
        try {
          await this.networkManager.removeNetwork(slug ?? net.Name.replace(/^kiln-preview-/, ''));
          removedNetworks += 1;
        } catch (err) {
          this.logger.debug({ err, network: net.Name }, 'Orphan network cleanup skipped');
        }
      }
    }

    if (removedContainers > 0 || removedNetworks > 0) {
      this.logger.info({ removedContainers, removedNetworks }, 'Startup orphan sweep complete');
    }
    return { removedContainers, removedNetworks };
  }
}
