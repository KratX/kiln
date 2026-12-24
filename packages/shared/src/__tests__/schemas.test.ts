import { describe, expect, it } from 'vitest';
import {
  DeployEventSchema,
  GitHubHttpsUrlSchema,
  ImageDigestRefSchema,
  MAX_CODE_BYTES,
  RESOURCE_CAPS,
  RUNTIME_PROFILES,
  RunRequestSchema,
  ValidBranchSchema,
  ValidSlugSchema,
  WorkerJobSchema,
  WorkerTokenClaimsSchema,
  assertSafeRelativePath,
  parseGitHubOwnerRepo,
  truncateUtf8,
} from '../index.js';

describe('RUNTIME_PROFILES Docker API invariants', () => {
  it('disables swap by setting memorySwapBytes === memoryBytes and uses integer nanoCpus', () => {
    for (const profile of Object.values(RUNTIME_PROFILES)) {
      expect(profile.memorySwapBytes).toBe(profile.memoryBytes);
      expect(Number.isInteger(profile.nanoCpus)).toBe(true);
      expect(profile.nanoCpus).toBeGreaterThanOrEqual(100_000_000);
      expect(profile.pidsLimit).toBeGreaterThan(0);
      expect(profile.timeoutMs).toBeGreaterThan(0);
    }
  });

  it('keeps profileA build disabled and profileB capped for Oracle 2 OCPU / 12 GB RAM', () => {
    expect(RESOURCE_CAPS.profileA.enableLocalBuilder).toBe(false);
    expect(RESOURCE_CAPS.profileA.maxConcurrentBuilds).toBe(0);
    expect(RESOURCE_CAPS.profileB.maxConcurrentBuilds).toBe(1);
    expect(RESOURCE_CAPS.profileB.maxLivePreviews).toBeLessThanOrEqual(6);
  });
});

describe('GitHubHttpsUrlSchema & parseGitHubOwnerRepo', () => {
  it('accepts valid public GitHub HTTPS URLs and normalizes them', () => {
    const parsed = GitHubHttpsUrlSchema.parse('https://github.com/Acme/My-App.git');
    expect(parseGitHubOwnerRepo(parsed)).toEqual({
      owner: 'acme',
      repo: 'my-app',
      normalizedUrl: 'https://github.com/acme/my-app',
    });
  });

  it('rejects non-GitHub, file://, ext::, credentials, and query URLs', () => {
    const badUrls = [
      'file:///etc/passwd',
      'ext::sh -c id',
      'http://github.com/acme/app',
      'https://gitlab.com/acme/app',
      'https://user:pass@github.com/acme/app',
      'https://github.com/acme/app?ref=main',
      'https://github.com/acme/app#frag',
      'https://github.com/acme/app/tree/main',
    ];
    for (const url of badUrls) {
      expect(GitHubHttpsUrlSchema.safeParse(url).success).toBe(false);
    }
  });
});

describe('ValidSlugSchema & ValidBranchSchema', () => {
  it('accepts valid slugs and blocks reserved or unsafe slugs', () => {
    expect(ValidSlugSchema.safeParse('my-demo-1').success).toBe(true);
    expect(ValidSlugSchema.safeParse('a').success).toBe(true);

    for (const bad of ['api', 'admin', 'www', 'MyApp', '-bad', 'bad-', 'a/b', 'bad..slug']) {
      expect(ValidSlugSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('rejects unsafe branch refs', () => {
    expect(ValidBranchSchema.safeParse('feat/my-branch').success).toBe(true);
    for (const bad of ['-flag', 'a..b', 'bad branch', 'bad~1']) {
      expect(ValidBranchSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('ImageDigestRefSchema (supply-chain pinning)', () => {
  it('accepts immutable sha256 digest refs and rejects mutable tags', () => {
    const sha = 'a'.repeat(64);
    expect(ImageDigestRefSchema.safeParse(`ghcr.io/org/kiln-preview@sha256:${sha}`).success).toBe(
      true,
    );
    expect(ImageDigestRefSchema.safeParse('ghcr.io/org/kiln-preview:latest').success).toBe(false);
    expect(ImageDigestRefSchema.safeParse('python:3.12-alpine').success).toBe(false);
  });
});

describe('RunRequestSchema & Worker contracts', () => {
  it('enforces UTF-8 byte cap on code', () => {
    const ok = RunRequestSchema.safeParse({ language: 'python', code: 'print(1)' });
    expect(ok.success).toBe(true);

    const tooBig = RunRequestSchema.safeParse({
      language: 'python',
      code: 'x'.repeat(MAX_CODE_BYTES + 1),
    });
    expect(tooBig.success).toBe(false);
  });

  it('validates worker JWT lifetime bounds', () => {
    const now = Math.floor(Date.now() / 1000);
    expect(
      WorkerTokenClaimsSchema.safeParse({
        iss: 'kiln-worker',
        aud: 'kiln-control-plane',
        workerId: 'worker-1',
        jti: '12345678-abcd',
        iat: now,
        exp: now + 60,
      }).success,
    ).toBe(true);

    expect(
      WorkerTokenClaimsSchema.safeParse({
        iss: 'kiln-worker',
        aud: 'kiln-control-plane',
        workerId: 'worker-1',
        jti: '12345678-abcd',
        iat: now,
        exp: now + 300,
      }).success,
    ).toBe(false);
  });

  it('parses discriminated unions for DeployEvent and WorkerJob', () => {
    const event = DeployEventSchema.parse({
      type: 'ready',
      deployId: 'dep-1',
      previewUrl: 'https://demo.kiln.duckdns.org',
      hostType: 'container',
      commitSha: 'b'.repeat(40),
      expiresAt: new Date().toISOString(),
      cacheHit: false,
    });
    expect(event.type).toBe('ready');

    const job = WorkerJobSchema.parse({
      kind: 'stop_preview',
      jobId: 'job-1',
      deployId: 'dep-1',
      slug: 'demo-1',
      reason: 'idle_timeout',
    });
    expect(job.kind).toBe('stop_preview');
  });
});

describe('Security helpers', () => {
  it('blocks path traversal and absolute paths', () => {
    expect(assertSafeRelativePath('assets/app.js')).toBe('assets/app.js');
    expect(() => assertSafeRelativePath('../etc/passwd')).toThrow();
    expect(() => assertSafeRelativePath('/etc/passwd')).toThrow();
    expect(() => assertSafeRelativePath('C:\\Windows\\system32')).toThrow();
    expect(() => assertSafeRelativePath('good\0bad')).toThrow();
  });

  it('truncates UTF-8 strings without breaking multibyte characters', () => {
    const { text, truncated } = truncateUtf8('hi 🚀 world', 5);
    expect(truncated).toBe(true);
    expect(text).toBe('hi ');
  });
});
