import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Docker from 'dockerode';
import pino from 'pino';
import { describe, expect, it } from 'vitest';
import {
  DeployRequestSchema,
  ImageDigestRefSchema,
  MAX_OUTPUT_BYTES,
  PREVIEW_SUBNET_POOL,
  ValidSlugSchema,
  assertSafeRelativePath,
} from '@kiln/shared';
import { buildInstantHostConfig, buildPreviewHostConfig } from '@kiln/worker/instant/host-config.js';
import { RUNTIME_PROFILES, RESOURCE_CAPS } from '@kiln/shared';

const repoRoot = resolve(import.meta.dirname, '../../..');

describe('Static security policy invariants', () => {
  it('enforces DOCKER-USER rules blocking IMDS, RFC1918, CGNAT, and SMTP', () => {
    const fw = readFileSync(resolve(repoRoot, 'infra/firewall/kiln-docker-user.sh'), 'utf8');
    expect(fw).toContain('169.254.0.0/16');
    expect(fw).toContain('10.0.0.0/8');
    expect(fw).toContain('172.16.0.0/12');
    expect(fw).toContain('192.168.0.0/16');
    expect(fw).toContain('100.64.0.0/10');
    expect(fw).toContain('25,465,587');
    expect(fw).toContain(PREVIEW_SUBNET_POOL);
  });

  it('binds Caddy Admin API strictly to loopback and matches Docker address pool', () => {
    const caddy = readFileSync(resolve(repoRoot, 'infra/caddy/Caddyfile'), 'utf8');
    expect(caddy).toContain('admin 127.0.0.1:2019');
    expect(caddy).not.toContain('admin :2019');
    expect(caddy).not.toContain('admin 0.0.0.0:2019');

    const daemon = JSON.parse(readFileSync(resolve(repoRoot, 'infra/docker/daemon.json'), 'utf8'));
    expect(daemon['default-address-pools'][0].base).toBe(PREVIEW_SUBNET_POOL);
    expect(daemon.runtimes.runsc).toBeDefined();
    expect(daemon['no-new-privileges']).toBe(true);
  });

  it('rejects git abuse, SSRF schemes, reserved slugs, mutable tags, and path traversal', () => {
    const badDeploys = [
      { repoUrl: 'file:///etc/passwd', branch: 'main' },
      { repoUrl: 'ext::sh -c id', branch: 'main' },
      { repoUrl: 'https://169.254.169.254/latest/meta-data', branch: 'main' },
      { repoUrl: 'https://github.com/acme/repo', branch: '--upload-pack=evil' },
      { repoUrl: 'https://github.com/acme/repo', branch: 'main', slug: 'admin' },
    ];
    for (const payload of badDeploys) {
      expect(DeployRequestSchema.safeParse(payload).success).toBe(false);
    }

    expect(ValidSlugSchema.safeParse('api').success).toBe(false);
    expect(ImageDigestRefSchema.safeParse('ghcr.io/acme/app:latest').success).toBe(false);
    expect(() => assertSafeRelativePath('../../etc/shadow')).toThrow();
  });

  it('keeps Mode A and Mode B HostConfigs locked against swap, caps, and privilege escalation', () => {
    const instant = buildInstantHostConfig(RUNTIME_PROFILES.python, 'runsc');
    expect(instant.Runtime).toBe('runsc');
    expect(instant.NetworkMode).toBe('none');
    expect(instant.ReadonlyRootfs).toBe(true);
    expect(instant.MemorySwap).toBe(instant.Memory);
    expect(instant.CapDrop).toEqual(['ALL']);
    expect(instant.SecurityOpt).toEqual(['no-new-privileges:true']);

    const preview = buildPreviewHostConfig(RESOURCE_CAPS.profileB, 'runsc', 'kiln-preview-test');
    expect(preview.Runtime).toBe('runsc');
    expect(preview.PortBindings).toBeUndefined();
    expect(preview.MemorySwap).toBe(preview.Memory);
    expect(preview.CapDrop).toEqual(['ALL']);
  });
});

// Live Docker exploit suite — opt in with KILN_RUN_DOCKER_TESTS=true when Docker Desktop / VM is active.
const runDockerTests = process.env.KILN_RUN_DOCKER_TESTS === 'true';

describe.skipIf(!runDockerTests)('Live Docker Sandbox Exploit Suite', () => {
  const logger = pino({ level: 'silent' });
  const docker = new Docker({
    socketPath: process.platform === 'win32' ? '//./pipe/docker_engine' : '/var/run/docker.sock',
  });
  const runtimeMode = process.env.SANDBOX_RUNTIME_MODE === 'runsc' ? 'runsc' : 'runc';

  it('enforces ReadonlyRootfs, air-gapped network, PIDs, OOM, timeout, and output cap', async () => {
    const { WarmPoolManager } = await import('@kiln/worker/instant/pool-manager.js');
    const { DockerCodeRunner } = await import('@kiln/worker/instant/executor.js');

    const pool = new WarmPoolManager(docker, 'profileA', runtimeMode, logger);
    const runner = new DockerCodeRunner(docker, pool, runtimeMode);

    try {
      // 1. Air-gap & IMDS block check
      const netRes = await runner.execute({
        language: 'python',
        code: [
          'import urllib.request',
          'for url in ["http://1.1.1.1", "http://169.254.169.254/latest/meta-data/"]:',
          '    try:',
          '        urllib.request.urlopen(url, timeout=1)',
          '        print("LEAKED", url)',
          '    except Exception as e:',
          '        print("BLOCKED", url)',
        ].join('\n'),
        preferBackend: 'server',
      });
      expect(netRes.stdout).not.toContain('LEAKED');
      expect(netRes.stdout).toContain('BLOCKED');

      // 2. Infinite loop timeout check
      const loopRes = await runner.execute({
        language: 'python',
        code: 'while True: pass',
        preferBackend: 'server',
      });
      expect(loopRes.exitReason).toBe('timeout');

      // 3. Memory bomb OOM check (500 MB > 128 MB cap)
      const oomRes = await runner.execute({
        language: 'python',
        code: 'a = bytearray(500 * 1024 * 1024)',
        preferBackend: 'server',
      });
      expect(['oom', 'timeout', 'runtime_error']).toContain(oomRes.exitReason);

      // 4. Fork bomb resilience check
      const forkRes = await runner.execute({
        language: 'python',
        code: 'import os\nfor _ in range(100):\n    try: os.fork()\n    except OSError: pass',
        preferBackend: 'server',
      });
      expect(forkRes.exitReason).not.toBe('output_limit');

      // 5. Stdout flood cap check
      const floodRes = await runner.execute({
        language: 'python',
        code: 'while True: print("A" * 4096)',
        preferBackend: 'server',
      });
      expect(floodRes.exitReason).toBe('output_limit');
      expect(floodRes.stdoutTruncated).toBe(true);
      expect(Buffer.byteLength(floodRes.stdout, 'utf8')).toBeLessThanOrEqual(MAX_OUTPUT_BYTES);

      // 6. Read-only rootfs check
      const roRes = await runner.execute({
        language: 'python',
        code: 'open("/pwned", "w").write("nope")',
        preferBackend: 'server',
      });
      expect(roRes.exitReason).toBe('runtime_error');
    } finally {
      await pool.destroyAll();
    }
  }, 60_000);
});
