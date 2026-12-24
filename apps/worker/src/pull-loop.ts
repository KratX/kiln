import type { Logger } from 'pino';
import { WorkerJobSchema, type WorkerJob } from '@kiln/shared';
import { mintWorkerJwt } from './auth.js';
import type { WorkerConfig } from './config.js';
import type { DockerCodeRunner } from './instant/executor.js';
import type { ContainerPreviewHost } from './preview/host.js';

/**
 * Outbound-only pull loop for kiln-worker.
 * Connects behind any NAT/firewall without exposing inbound worker ports.
 */
export class WorkerPullLoop {
  private abortController?: AbortController;
  private running = false;
  private activeQueueDepth = 0;

  constructor(
    private readonly config: WorkerConfig,
    private readonly codeRunner: DockerCodeRunner,
    private readonly previewHost: ContainerPreviewHost,
    private readonly logger: Logger,
    private readonly fetchFn: typeof fetch = fetch,
  ) {}

  start(): void {
    if (this.running) return;
    if (!this.config.jwtPrivateKeyPem) {
      this.logger.warn(
        'KILN_JWT_PRIVATE_KEY_PEM not set; outbound pull loop disabled (standalone local mode)',
      );
      return;
    }
    this.running = true;
    this.abortController = new AbortController();
    void this.loop(this.abortController.signal);
  }

  stop(): void {
    this.running = false;
    this.abortController?.abort();
  }

  getQueueDepth(): number {
    return this.activeQueueDepth;
  }

  private async loop(signal: AbortSignal): Promise<void> {
    let backoffMs = this.config.pullIntervalMs;

    while (this.running && !signal.aborted) {
      try {
        const token = await mintWorkerJwt({
          workerId: this.config.workerId,
          privateKeyPem: this.config.jwtPrivateKeyPem!,
        });

        const res = await this.fetchFn(`${this.config.controlPlaneUrl}/api/worker/claim`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            workerId: this.config.workerId,
            profile: this.config.profileId,
            runtimeMode: this.config.runtimeMode,
            activePreviews: this.previewHost.activeCount(),
            maxLivePreviews: this.config.caps.maxLivePreviews,
          }),
          signal: AbortSignal.any([signal, AbortSignal.timeout(this.config.pullTimeoutMs)]),
        });

        if (res.status === 204) {
          backoffMs = this.config.pullIntervalMs;
          await sleep(this.config.pullIntervalMs, signal);
          continue;
        }
        if (!res.ok) {
          throw new Error(`Worker claim returned HTTP ${res.status}`);
        }

        const raw = await res.json();
        const job = WorkerJobSchema.parse(raw);
        backoffMs = this.config.pullIntervalMs;
        await this.dispatchJob(job, signal);
      } catch (err) {
        if (signal.aborted) break;
        this.logger.warn({ err, backoffMs }, 'Pull loop error; backing off');
        await sleep(backoffMs, signal);
        backoffMs = Math.min(backoffMs * 2, 30_000);
      }
    }
  }

  private async dispatchJob(job: WorkerJob, signal: AbortSignal): Promise<void> {
    this.activeQueueDepth += 1;
    try {
      let payload: unknown;
      if (job.kind === 'instant_run') {
        const result = await this.codeRunner.execute(job.request, signal);
        payload = { jobId: job.jobId, ok: true, kind: job.kind, result };
      } else if (job.kind === 'start_preview') {
        const record = await this.previewHost.startPreview({
          deployId: job.deployId,
          slug: job.slug,
          commitSha: job.commitSha,
          imageDigest: job.imageDigest,
          port: job.port,
          env: job.env,
        });
        payload = {
          jobId: job.jobId,
          ok: true,
          kind: job.kind,
          deployId: job.deployId,
          previewUrl: record.publicUrl,
          expiresAt: new Date(record.expiresAtMs).toISOString(),
        };
      } else {
        await this.previewHost.stopPreview(job.slug, job.reason);
        payload = { jobId: job.jobId, ok: true, kind: job.kind, deployId: job.deployId };
      }
      await this.reportResult(payload, signal);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error({ err, jobId: job.jobId, kind: job.kind }, 'Job execution failed');
      await this.reportResult({ jobId: job.jobId, ok: false, kind: job.kind, error: message }, signal);
    } finally {
      this.activeQueueDepth = Math.max(0, this.activeQueueDepth - 1);
    }
  }

  private async reportResult(payload: unknown, signal: AbortSignal): Promise<void> {
    const token = await mintWorkerJwt({
      workerId: this.config.workerId,
      privateKeyPem: this.config.jwtPrivateKeyPem!,
    });
    await this.fetchFn(`${this.config.controlPlaneUrl}/api/worker/results`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
    });
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });
}
