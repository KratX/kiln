import { MAX_LOG_TAIL_BYTES, truncateUtf8, type DeployEvent } from '@kiln/shared';

type EventListener = (event: DeployEvent) => void;

export interface DeploymentRecord {
  id: string;
  slug: string;
  repoUrl: string;
  branch: string;
  commitSha: string;
  cacheKey: string;
  hostType: 'static' | 'container';
  status:
    | 'queued'
    | 'cloning'
    | 'building'
    | 'pushing'
    | 'pulling'
    | 'starting'
    | 'active'
    | 'reaping'
    | 'deleted'
    | 'failed';
  previewUrl?: string;
  imageDigest?: string;
  logTail: string;
  logTruncated: boolean;
  createdAt: string;
  expiresAt?: string;
  errorMessage?: string;
}

/**
 * In-memory SSE event bus & deployment registry with a strict 64 KB log tail cap.
 */
export class DeploymentStore {
  private readonly deployments = new Map<string, DeploymentRecord>();
  private readonly listeners = new Map<string, Set<EventListener>>();
  private readonly history = new Map<string, DeployEvent[]>();

  create(record: DeploymentRecord): void {
    this.deployments.set(record.id, record);
    this.history.set(record.id, []);
  }

  get(id: string): DeploymentRecord | undefined {
    return this.deployments.get(id);
  }

  list(): DeploymentRecord[] {
    return [...this.deployments.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  findByCacheKey(cacheKey: string): DeploymentRecord | undefined {
    for (const dep of this.deployments.values()) {
      if (dep.cacheKey === cacheKey && dep.status === 'active' && dep.previewUrl) {
        return dep;
      }
    }
    return undefined;
  }

  emit(deployId: string, event: DeployEvent): void {
    const dep = this.deployments.get(deployId);
    if (dep) {
      if (event.type === 'status') {
        dep.status = event.status;
      } else if (event.type === 'log') {
        const combined = dep.logTail + event.chunk;
        const capped = truncateUtf8(combined, MAX_LOG_TAIL_BYTES);
        dep.logTail = capped.text;
        if (capped.truncated) dep.logTruncated = true;
      } else if (event.type === 'ready') {
        dep.status = 'active';
        dep.hostType = event.hostType;
        dep.previewUrl = event.previewUrl;
        dep.expiresAt = event.expiresAt;
      } else if (event.type === 'error') {
        dep.status = 'failed';
        dep.errorMessage = event.message;
      } else if (event.type === 'closed') {
        dep.status = event.reason === 'failed' ? 'failed' : 'deleted';
      }
    }

    const hist = this.history.get(deployId) ?? [];
    hist.push(event);
    if (hist.length > 200) hist.shift();
    this.history.set(deployId, hist);

    const subs = this.listeners.get(deployId);
    if (subs) {
      for (const listener of subs) listener(event);
    }
  }

  subscribe(deployId: string, listener: EventListener): () => void {
    const hist = this.history.get(deployId) ?? [];
    for (const event of hist) listener(event);

    let subs = this.listeners.get(deployId);
    if (!subs) {
      subs = new Set();
      this.listeners.set(deployId, subs);
    }
    subs.add(listener);
    return () => {
      subs?.delete(listener);
      if (subs && subs.size === 0) {
        this.listeners.delete(deployId);
      }
    };
  }
}
