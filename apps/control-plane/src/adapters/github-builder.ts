import type { DeployRequest } from '@kiln/shared';

export interface GitHubDispatchOptions {
  readonly buildRepo: string;
  readonly token: string;
  readonly callbackUrl: string;
  readonly fetchFn?: typeof fetch;
}

/**
 * Triggers `.github/workflows/build-preview.yml` via workflow_dispatch so heavy
 * Railpack/BuildKit builds never spike RAM on runtime worker VMs.
 */
export async function dispatchGitHubPreviewBuild(
  options: GitHubDispatchOptions,
  params: {
    deployId: string;
    request: DeployRequest;
    commitSha: string;
    slug: string;
  },
): Promise<void> {
  const fetchFn = options.fetchFn ?? fetch;
  const res = await fetchFn(
    `https://api.github.com/repos/${options.buildRepo}/actions/workflows/build-preview.yml/dispatches`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${options.token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'kiln-control-plane',
      },
      body: JSON.stringify({
        ref: 'main',
        inputs: {
          deploy_id: params.deployId,
          repo_url: params.request.repoUrl,
          branch: params.request.branch,
          commit_sha: params.commitSha,
          slug: params.slug,
          mode: params.request.mode,
          callback_url: options.callbackUrl,
        },
      }),
    },
  );

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`GitHub Actions dispatch failed (${res.status}): ${body}`);
  }
}
