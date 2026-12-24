import { createHash } from 'node:crypto';
import {
  DeployRequestSchema,
  MAX_REPO_SIZE_MB,
  parseGitHubOwnerRepo,
  type DeployRequest,
} from '@kiln/shared';

export interface PreflightResult {
  readonly normalizedUrl: string;
  readonly owner: string;
  readonly repo: string;
  readonly branch: string;
  readonly commitSha: string;
  readonly cacheKey: string;
  readonly repoSizeKb: number;
}

/**
 * Validates a public GitHub repo request, verifies size cap via GitHub API,
 * resolves the branch to an immutable commit SHA, and computes the dedup cacheKey.
 */
export async function validateAndResolveRepo(
  rawRequest: DeployRequest,
  fetchFn: typeof fetch = fetch,
): Promise<PreflightResult> {
  const request = DeployRequestSchema.parse(rawRequest);
  const { owner, repo, normalizedUrl } = parseGitHubOwnerRepo(request.repoUrl);

  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'kiln-worker',
  };

  const repoRes = await fetchFn(`https://api.github.com/repos/${owner}/${repo}`, { headers });
  if (!repoRes.ok) {
    throw new Error(`GitHub repository check failed (${repoRes.status}): ${owner}/${repo}`);
  }
  const repoJson = (await repoRes.json()) as { private?: boolean; size?: number };
  if (repoJson.private) {
    throw new Error('Only public GitHub repositories are supported');
  }
  const repoSizeKb = repoJson.size ?? 0;
  if (repoSizeKb > MAX_REPO_SIZE_MB * 1024) {
    throw new Error(`Repository exceeds ${MAX_REPO_SIZE_MB} MB limit (${Math.round(repoSizeKb / 1024)} MB)`);
  }

  const branchRes = await fetchFn(
    `https://api.github.com/repos/${owner}/${repo}/branches/${encodeURIComponent(request.branch)}`,
    { headers },
  );
  if (!branchRes.ok) {
    throw new Error(`Branch '${request.branch}' not found (${branchRes.status})`);
  }
  const branchJson = (await branchRes.json()) as { commit?: { sha?: string } };
  const commitSha = branchJson.commit?.sha;
  if (!commitSha || !/^[a-f0-9]{40}$/.test(commitSha)) {
    throw new Error(`Failed to resolve commit SHA for ${owner}/${repo}@${request.branch}`);
  }

  const cacheKey = createHash('sha256').update(`${normalizedUrl}:${commitSha}`).digest('hex');

  return {
    normalizedUrl,
    owner,
    repo,
    branch: request.branch,
    commitSha,
    cacheKey,
    repoSizeKb,
  };
}
