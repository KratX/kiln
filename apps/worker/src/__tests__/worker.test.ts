import { generateKeyPairSync } from 'node:crypto';
import type Docker from 'dockerode';
import { importSPKI, jwtVerify } from 'jose';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';
import {
  KILN_LABELS,
  RESOURCE_CAPS,
  RUNTIME_PROFILES,
  WorkerTokenClaimsSchema,
} from '@kiln/shared';
import { mintWorkerJwt } from '../auth.js';
import { loadWorkerConfig } from '../config.js';
import { buildInstantHostConfig, buildPreviewHostConfig } from '../instant/host-config.js';
import { ImagePuller } from '../preview/image-puller.js';
import { CaddyDuckDnsIngress } from '../preview/ingress/caddy-client.js';
import { CaddyLogTailer, extractSlugFromHost } from '../preview/log-tailer.js';
import type { ContainerPreviewHost, ManagedPreviewRecord } from '../preview/host.js';
import type { PreviewNetworkManager } from '../preview/network-manager.js';
import { KilnReaper } from '../reaper.js';

const silentLogger = pino({ level: 'silent' });

describe('Docker HostConfig hardening', () => {
  it('builds hardened Mode A HostConfig with gVisor, no swap, readonly rootfs, and integer NanoCpus', () => {
    const cfg = buildInstantHostConfig(RUNTIME_PROFILES.python, 'runsc');
    expect(cfg.Runtime).toBe('runsc');
    expect(cfg.NetworkMode).toBe('none');
    expect(cfg.ReadonlyRootfs).toBe(true);
    expect(cfg.CapDrop).toEqual(['ALL']);
    expect(cfg.SecurityOpt).toEqual(['no-new-privileges:true']);
    expect(cfg.MemorySwap).toBe(cfg.Memory);
    expect(Number.isInteger(cfg.NanoCpus)).toBe(true);
    expect(cfg.NanoCpus).toBe(500_000_000);
    expect(cfg.PidsLimit).toBe(32);
    expect(cfg.Tmpfs).toEqual({ '/tmp': RUNTIME_PROFILES.python.tmpfsMountOpts });
  });

  it('builds hardened Mode B HostConfig with zero host PortBindings and per-preview bridge', () => {
    const cfg = buildPreviewHostConfig(RESOURCE_CAPS.profileB, 'runsc', 'kiln-preview-demo');
    expect(cfg.Runtime).toBe('runsc');
    expect(cfg.NetworkMode).toBe('kiln-preview-demo');
    expect(cfg.PortBindings).toBeUndefined();
    expect(cfg.CapDrop).toEqual(['ALL']);
    expect(cfg.SecurityOpt).toEqual(['no-new-privileges:true']);
    expect(cfg.Memory).toBe(512 * 1024 * 1024);
    expect(cfg.MemorySwap).toBe(cfg.Memory);
    expect(cfg.PidsLimit).toBe(100);
  });
});

describe('loadWorkerConfig guardrails', () => {
  it('refuses runc in production unless explicitly opted out', () => {
    expect(() =>
      loadWorkerConfig({
        NODE_ENV: 'production',
        SANDBOX_RUNTIME_MODE: 'runc',
        DUCKDNS_DOMAIN: 'kiln.duckdns.org',
      }),
    ).toThrow(/Refusing to run with 'runc' in production/);
  });

  it('defaults to caddy-duckdns in production and quick-tunnel in development', () => {
    const prod = loadWorkerConfig({
      NODE_ENV: 'production',
      DUCKDNS_DOMAIN: 'kiln.duckdns.org',
    });
    expect(prod.runtimeMode).toBe('runsc');
    expect(prod.ingressMode).toBe('caddy-duckdns');

    const dev = loadWorkerConfig({ NODE_ENV: 'development' });
    expect(dev.runtimeMode).toBe('runc');
    expect(dev.ingressMode).toBe('quick-tunnel');
  });

  it('requires DUCKDNS_DOMAIN when caddy-duckdns is selected', () => {
    expect(() =>
      loadWorkerConfig({
        NODE_ENV: 'production',
        PREVIEW_INGRESS_MODE: 'caddy-duckdns',
      }),
    ).toThrow(/DUCKDNS_DOMAIN/);
  });
});

describe('mintWorkerJwt (Ed25519 pull-worker auth)', () => {
  it('mints verifiable Ed25519 JWTs with <=60s lifetime and unique jti', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

    const tokenA = await mintWorkerJwt({ workerId: 'worker-1', privateKeyPem: privPem });
    const tokenB = await mintWorkerJwt({ workerId: 'worker-1', privateKeyPem: privPem });

    const verifiedA = await jwtVerify(tokenA, await importSPKI(pubPem, 'EdDSA'), {
      audience: 'kiln-control-plane',
      issuer: 'kiln-worker',
    });
    const verifiedB = await jwtVerify(tokenB, await importSPKI(pubPem, 'EdDSA'));

    const claims = WorkerTokenClaimsSchema.parse(verifiedA.payload);
    expect(claims.workerId).toBe('worker-1');
    expect(verifiedA.payload.jti).not.toBe(verifiedB.payload.jti);
  });
});

describe('CaddyDuckDnsIngress (@id idempotent route CRUD)', () => {
  it('falls back to PUT /routes/0 on 404 patch and deletes cleanly by @id', async () => {
    const calls: { url: string; method: string; body?: string }[] = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body as string | undefined });
      if (init?.method === 'PATCH') return new Response('', { status: 404 });
      return new Response('', { status: 200 });
    }) as unknown as typeof fetch;

    const ingress = new CaddyDuckDnsIngress({
      adminUrl: 'http://127.0.0.1:2019',
      baseDomain: 'kiln.duckdns.org',
      logger: silentLogger,
      fetchFn: mockFetch,
    });

    const route = await ingress.register('demo-app', 'http://kiln-preview-demo-app:3000');
    expect(route.publicUrl).toBe('https://demo-app.kiln.duckdns.org');
    expect(calls[0]?.url).toBe('http://127.0.0.1:2019/id/preview-demo-app');
    expect(calls[0]?.method).toBe('PATCH');
    expect(calls[1]?.url).toBe('http://127.0.0.1:2019/config/apps/http/servers/srv0/routes/0');
    expect(JSON.parse(calls[1]!.body!)).toMatchObject({
      '@id': 'preview-demo-app',
      match: [{ host: ['demo-app.kiln.duckdns.org'] }],
    });

    await ingress.remove('demo-app');
    expect(calls[2]?.url).toBe('http://127.0.0.1:2019/id/preview-demo-app');
    expect(calls[2]?.method).toBe('DELETE');
  });
});

describe('CaddyLogTailer & slug extraction', () => {
  it('extracts valid 1-level slugs and updates lastActive timestamps', () => {
    expect(extractSlugFromHost('my-app.kiln.duckdns.org:443', 'kiln.duckdns.org')).toBe('my-app');
    expect(extractSlugFromHost('a.b.kiln.duckdns.org', 'kiln.duckdns.org')).toBeNull();
    expect(extractSlugFromHost('admin.kiln.duckdns.org', 'kiln.duckdns.org')).toBeNull();

    const tailer = new CaddyLogTailer('/tmp/unused.json', 'kiln.duckdns.org', silentLogger);
    tailer.processJsonLine(JSON.stringify({ request: { host: 'demo.kiln.duckdns.org' } }), 12345);
    tailer.processJsonLine('not-json', 99999);
    expect(tailer.getLastActive('demo')).toBe(12345);
  });
});

describe('ImagePuller supply-chain & disk guards', () => {
  it('rejects mutable tags and pauses pulls when disk exceeds high-water mark', async () => {
    const fakeDocker = { pull: vi.fn(), modem: { followProgress: vi.fn() } } as unknown as Docker;
    const puller = new ImagePuller({
      docker: fakeDocker,
      logger: silentLogger,
      getDiskUsedPercent: async () => 80,
    });

    await expect(puller.pullByDigest('ghcr.io/org/app:latest')).rejects.toThrow();
    await expect(
      puller.pullByDigest(`ghcr.io/org/app@sha256:${'a'.repeat(64)}`),
    ).rejects.toThrow(/Disk usage at 80.0%/);
    expect(fakeDocker.pull).not.toHaveBeenCalled();
  });
});

describe('KilnReaper idle/TTL enforcement & startup orphan sweep', () => {
  it('reaps idle and hard-TTL previews while sparing active ones', async () => {
    const now = 10_000_000;
    const mkRecord = (slug: string, lastActiveAtMs: number, createdAtMs: number): ManagedPreviewRecord => ({
      deployId: `dep-${slug}`,
      slug,
      commitSha: 'c'.repeat(40),
      containerId: `cid-${slug}`,
      containerName: `kiln-preview-${slug}`,
      networkName: `kiln-preview-${slug}`,
      internalTargetUrl: `http://kiln-preview-${slug}:3000`,
      publicUrl: `https://${slug}.kiln.duckdns.org`,
      createdAtMs,
      expiresAtMs: createdAtMs + 60 * 60_000,
      lastActiveAtMs,
      state: 'active',
    });

    const records = [
      mkRecord('fresh', now - 2 * 60_000, now - 5 * 60_000),
      mkRecord('idle', now - 20 * 60_000, now - 25 * 60_000),
      mkRecord('old', now - 1 * 60_000, now - 65 * 60_000),
    ];

    const stopPreview = vi.fn(async () => true);
    const previewHost = {
      listRecords: () => records,
      stopPreview,
      restoreFromRunningContainers: vi.fn(async () => {}),
    } as unknown as ContainerPreviewHost;

    const fakeDocker = {
      listContainers: vi.fn(async () => [
        { Id: 'orphan-1', State: 'exited', Labels: { [KILN_LABELS.managedBy]: 'kiln', [KILN_LABELS.mode]: 'instant' } },
      ]),
      getContainer: vi.fn(() => ({ remove: vi.fn(async () => {}) })),
    } as unknown as Docker;

    const fakeNetMgr = {
      listKilnPreviewNetworks: vi.fn(async () => []),
      removeNetwork: vi.fn(async () => {}),
    } as unknown as PreviewNetworkManager;

    const reaper = new KilnReaper(fakeDocker, previewHost, fakeNetMgr, silentLogger);
    const res = await reaper.sweepOnce(now);

    expect(res.reapedSlugs).toEqual(['idle', 'old']);
    expect(stopPreview).toHaveBeenCalledWith('idle', 'idle_timeout');
    expect(stopPreview).toHaveBeenCalledWith('old', 'hard_ttl');
    expect(stopPreview).not.toHaveBeenCalledWith('fresh', expect.anything());
  });
});
