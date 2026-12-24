import type { RunResult, WorkerJob } from '@kiln/shared';

export interface WorkerResultPayload {
  readonly jobId: string;
  readonly ok: boolean;
  readonly kind: WorkerJob['kind'];
  readonly result?: RunResult;
  readonly deployId?: string;
  readonly previewUrl?: string;
  readonly expiresAt?: string;
  readonly error?: string;
}

interface PendingWaiter {
  resolve(payload: WorkerResultPayload): void;
  reject(err: Error): void;
  timer: NodeJS.Timeout;
}

/**
 * Pull-based job queue with atomic single-claim semantics.
 * Workers claim jobs outbound; waiters resolve when the worker reports completion.
 */
export class WorkerJobQueue {
  private readonly pending: WorkerJob[] = [];
  private readonly claimed = new Set<string>();
  private readonly waiters = new Map<string, PendingWaiter>();

  enqueue(job: WorkerJob): void {
    this.pending.push(job);
  }

  /** Atomically pops the next unclaimed job for a pull-based worker. */
  claimNext(): WorkerJob | undefined {
    const job = this.pending.shift();
    if (!job) return undefined;
    this.claimed.add(job.jobId);
    return job;
  }

  waitForResult(jobId: string, timeoutMs: number): Promise<WorkerResultPayload> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters.delete(jobId);
        this.claimed.delete(jobId);
        reject(new Error(`Timed out waiting for worker result (${timeoutMs} ms)`));
      }, timeoutMs);
      this.waiters.set(jobId, { resolve, reject, timer });
    });
  }

  complete(payload: WorkerResultPayload): boolean {
    if (!this.claimed.has(payload.jobId)) {
      return false;
    }
    this.claimed.delete(payload.jobId);
    const waiter = this.waiters.get(payload.jobId);
    if (waiter) {
      clearTimeout(waiter.timer);
      this.waiters.delete(payload.jobId);
      waiter.resolve(payload);
    }
    return true;
  }

  pendingCount(): number {
    return this.pending.length;
  }
}
