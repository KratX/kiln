import type Docker from 'dockerode';
import type { Logger } from 'pino';
import {
  MAX_CONCURRENT_TEARDOWNS,
  RUNTIME_PROFILES,
  type Language,
  type SandboxRuntimeMode,
  type WorkerProfileId,
} from '@kiln/shared';
import { buildInstantHostConfig, buildInstantLabels } from './host-config.js';

export interface AcquiredContainer {
  readonly container: Docker.Container;
  readonly executionMode: 'warm_hit' | 'cold_start';
}

/**
 * In-memory, single-use warm container pool per language.
 * Avoids remote Redis split-brain and preserves Upstash free-tier command limits.
 */
export class WarmPoolManager {
  private readonly pools = new Map<Language, Docker.Container[]>();
  private readonly creating = new Map<Language, number>();
  private readonly teardownQueue: Docker.Container[] = [];
  private readonly inFlightTeardowns = new Set<Promise<void>>();
  private readonly inFlightReplenish = new Set<Promise<void>>();
  private activeTeardowns = 0;
  private stopped = false;

  constructor(
    private readonly docker: Docker,
    private readonly profileId: WorkerProfileId,
    private readonly runtimeMode: SandboxRuntimeMode,
    private readonly logger: Logger,
  ) {
    for (const lang of Object.keys(RUNTIME_PROFILES) as Language[]) {
      this.pools.set(lang, []);
      this.creating.set(lang, 0);
    }
  }

  private getTarget(language: Language): number {
    const profile = RUNTIME_PROFILES[language];
    return this.profileId === 'profileB'
      ? profile.warmPoolTargetProfileB
      : profile.warmPoolTargetProfileA;
  }

  private trackReplenish(language: Language): void {
    const task = this.replenish(language).finally(() => {
      this.inFlightReplenish.delete(task);
    });
    this.inFlightReplenish.add(task);
  }

  async warmAll(): Promise<void> {
    const tasks: Promise<void>[] = [];
    for (const lang of Object.keys(RUNTIME_PROFILES) as Language[]) {
      const task = this.replenish(lang).finally(() => {
        this.inFlightReplenish.delete(task);
      });
      this.inFlightReplenish.add(task);
      tasks.push(task);
    }
    await Promise.allSettled(tasks);
  }

  /**
   * Atomically pops a pre-warmed single-use container, or cold-starts a fresh one.
   * Returned containers must NEVER be placed back into the pool.
   */
  async acquire(language: Language): Promise<AcquiredContainer> {
    const queue = this.pools.get(language);
    const warm = queue?.pop();
    if (warm) {
      this.trackReplenish(language);
      return { container: warm, executionMode: 'warm_hit' };
    }

    const fresh = await this.createContainer(language);
    this.trackReplenish(language);
    return { container: fresh, executionMode: 'cold_start' };
  }

  /** Schedules container destruction in a bounded background queue. */
  scheduleTeardown(container: Docker.Container): void {
    this.teardownQueue.push(container);
    this.drainTeardowns();
  }

  private drainTeardowns(): void {
    while (this.activeTeardowns < MAX_CONCURRENT_TEARDOWNS && this.teardownQueue.length > 0) {
      const container = this.teardownQueue.shift()!;
      this.activeTeardowns += 1;
      const task = this.destroyContainer(container).finally(() => {
        this.activeTeardowns -= 1;
        this.inFlightTeardowns.delete(task);
        this.drainTeardowns();
      });
      this.inFlightTeardowns.add(task);
    }
  }

  private async replenish(language: Language): Promise<void> {
    if (this.stopped) return;
    const target = this.getTarget(language);
    const queue = this.pools.get(language)!;

    while (!this.stopped && queue.length + (this.creating.get(language) ?? 0) < target) {
      this.creating.set(language, (this.creating.get(language) ?? 0) + 1);
      try {
        const container = await this.createContainer(language);
        if (this.stopped) {
          await this.destroyContainer(container);
          return;
        }
        queue.push(container);
      } catch (err) {
        this.logger.warn({ err, language }, 'Failed to replenish warm container pool');
        return;
      } finally {
        this.creating.set(language, Math.max(0, (this.creating.get(language) ?? 1) - 1));
      }
    }
  }

  private async createContainer(language: Language): Promise<Docker.Container> {
    const profile = RUNTIME_PROFILES[language];
    const container = await this.docker.createContainer({
      Image: profile.image,
      Cmd: ['sleep', 'infinity'],
      User: '1000:1000',
      WorkingDir: '/tmp',
      AttachStdout: false,
      AttachStderr: false,
      AttachStdin: false,
      Tty: false,
      Labels: buildInstantLabels(language),
      HostConfig: buildInstantHostConfig(profile, this.runtimeMode),
    });
    await container.start();
    return container;
  }

  async destroyContainer(container: Docker.Container): Promise<void> {
    try {
      await container.kill().catch(() => {
        // Container may already be stopped/OOM-killed.
      });
      await container.remove({ force: true });
    } catch (err) {
      this.logger.debug({ err, containerId: container.id }, 'Container cleanup warning');
    }
  }

  getStats(): { warmPoolByLang: Record<Language, number>; pendingTeardowns: number } {
    const warmPoolByLang = {} as Record<Language, number>;
    for (const lang of Object.keys(RUNTIME_PROFILES) as Language[]) {
      warmPoolByLang[lang] = this.pools.get(lang)?.length ?? 0;
    }
    return {
      warmPoolByLang,
      pendingTeardowns: this.teardownQueue.length + this.activeTeardowns,
    };
  }

  async destroyAll(): Promise<void> {
    this.stopped = true;
    await Promise.allSettled([...this.inFlightReplenish]);
    const all: Docker.Container[] = [...this.teardownQueue.splice(0)];
    for (const queue of this.pools.values()) {
      all.push(...queue.splice(0));
    }
    await Promise.allSettled([
      ...this.inFlightTeardowns,
      ...all.map((c) => this.destroyContainer(c)),
    ]);
  }
}
