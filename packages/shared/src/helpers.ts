/**
 * Browser-safe pure helpers (no Node built-ins) so @kiln/shared works in kiln-web too.
 */

export interface ParsedGitHubRepo {
  readonly owner: string;
  readonly repo: string;
  readonly normalizedUrl: string;
}

/**
 * Parses and normalizes a validated public GitHub HTTPS URL.
 * Throws if the URL does not match https://github.com/<owner>/<repo>(.git)?.
 */
export function parseGitHubOwnerRepo(rawUrl: string): ParsedGitHubRepo {
  const trimmed = rawUrl.trim();
  const match = /^https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?$/.exec(
    trimmed,
  );
  if (!match || !match[1] || !match[2]) {
    throw new Error(`Invalid GitHub HTTPS URL: ${rawUrl}`);
  }
  const owner = match[1].toLowerCase();
  const repo = match[2].toLowerCase();
  return {
    owner,
    repo,
    normalizedUrl: `https://github.com/${owner}/${repo}`,
  };
}

/**
 * Rejects absolute paths, Windows drive letters, null bytes, and '..' traversal segments.
 * Used by both static bundle uploaders and git clone output sanitizers.
 */
export function assertSafeRelativePath(relativePath: string): string {
  if (relativePath.includes('\0')) {
    throw new Error('Path contains null byte');
  }
  const normalized = relativePath.replaceAll('\\', '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new Error(`Absolute paths are not allowed: ${relativePath}`);
  }
  const segments = normalized.split('/');
  if (segments.some((seg) => seg === '..')) {
    throw new Error(`Path traversal detected: ${relativePath}`);
  }
  return normalized;
}

/**
 * Truncates text cleanly to at most `maxBytes` UTF-8 bytes without splitting multibyte chars.
 */
export function truncateUtf8(
  input: string,
  maxBytes: number,
): { text: string; truncated: boolean } {
  const encoder = new TextEncoder();
  const encoded = encoder.encode(input);
  if (encoded.byteLength <= maxBytes) {
    return { text: input, truncated: false };
  }
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let end = maxBytes;
  // Back off UTF-8 continuation bytes (10xxxxxx) to avoid trailing replacement char.
  while (end > 0 && (encoded[end]! & 0b1100_0000) === 0b1000_0000) {
    end -= 1;
  }
  return { text: decoder.decode(encoded.subarray(0, end)), truncated: true };
}
