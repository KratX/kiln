import type { DeployEvent, DeployRequest, RunRequest, RunResult } from '@kiln/shared';

const BASE_URL = (process.env.NEXT_PUBLIC_CONTROL_PLANE_URL ?? 'http://localhost:4000').replace(
  /\/+$/,
  '',
);

export interface SnippetItem {
  id: string;
  title: string;
  language: string;
  code: string;
  createdAt: string;
}

export interface DeploymentSummary {
  id: string;
  slug: string;
  repoUrl: string;
  branch: string;
  commitSha: string;
  hostType: 'static' | 'container';
  status: string;
  previewUrl?: string;
  createdAt: string;
  expiresAt?: string;
}

export interface DeployResponse {
  deployId: string;
  slug: string;
  commitSha: string;
  cacheHit: boolean;
  previewUrl?: string;
  hostType?: 'static' | 'container';
  streamToken?: string;
}

export async function runOnServer(request: RunRequest): Promise<RunResult> {
  const res = await fetch(`${BASE_URL}/api/run`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error ?? `Server run failed (${res.status})`);
  }
  return (await res.json()) as RunResult;
}

export async function createDeployment(request: DeployRequest): Promise<DeployResponse> {
  const res = await fetch(`${BASE_URL}/api/deploy`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => ({}))) as { error?: string };
    throw new Error(err.error ?? `Deploy failed (${res.status})`);
  }
  return (await res.json()) as DeployResponse;
}

export async function listDeployments(): Promise<DeploymentSummary[]> {
  const res = await fetch(`${BASE_URL}/api/deployments`);
  if (!res.ok) return [];
  const data = (await res.json()) as { deployments?: DeploymentSummary[] };
  return data.deployments ?? [];
}

export async function deleteDeployment(id: string): Promise<void> {
  await fetch(`${BASE_URL}/api/deployments/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function subscribeDeployEvents(
  deployId: string,
  streamToken: string | undefined,
  onEvent: (event: DeployEvent) => void,
): () => void {
  const qs = streamToken ? `?token=${encodeURIComponent(streamToken)}` : '';
  const source = new EventSource(`${BASE_URL}/api/deployments/${encodeURIComponent(deployId)}/events${qs}`);
  source.onmessage = (ev) => {
    try {
      onEvent(JSON.parse(ev.data) as DeployEvent);
    } catch {
      // Ignore malformed frames.
    }
  };
  return () => source.close();
}

export async function listSnippets(): Promise<SnippetItem[]> {
  const res = await fetch(`${BASE_URL}/api/snippets`);
  if (!res.ok) return [];
  const data = (await res.json()) as { snippets?: SnippetItem[] };
  return data.snippets ?? [];
}

export async function saveSnippet(input: {
  title: string;
  language: string;
  code: string;
}): Promise<SnippetItem> {
  const res = await fetch(`${BASE_URL}/api/snippets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(`Save failed (${res.status})`);
  return (await res.json()) as SnippetItem;
}

export async function deleteSnippet(id: string): Promise<void> {
  await fetch(`${BASE_URL}/api/snippets/${encodeURIComponent(id)}`, { method: 'DELETE' });
}
