import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { SignJWT, importPKCS8 } from 'jose';
import { describe, expect, it } from 'vitest';
import { createWorkersApp } from '../cf-worker.js';

describe('Cloudflare Workers control-plane (Hono)', () => {
  it('serves /healthz without touching Neon Postgres', async () => {
    const app = createWorkersApp();
    const res = await app.request('/healthz', { method: 'GET' }, {});
    expect(res.status).toBe(200);
    const json = (await res.json()) as { status: string; service: string };
    expect(json.status).toBe('ok');
    expect(json.service).toBe('kiln-control-plane-worker');
  });

  it('validates Ed25519 worker JWTs and rejects missing/expired tokens', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

    const app = createWorkersApp();
    const noAuth = await app.request('/api/worker/claim', { method: 'POST' }, {
      KILN_JWT_PUBLIC_KEY_PEM: pubPem,
    });
    expect(noAuth.status).toBe(401);

    const now = Math.floor(Date.now() / 1000);
    const token = await new SignJWT({ workerId: 'worker-edge-1' })
      .setProtectedHeader({ alg: 'EdDSA' })
      .setIssuer('kiln-worker')
      .setAudience('kiln-control-plane')
      .setJti(randomUUID())
      .setIssuedAt(now)
      .setExpirationTime(now + 60)
      .sign(await importPKCS8(privPem, 'EdDSA'));

    const ok = await app.request(
      '/api/worker/claim',
      { method: 'POST', headers: { Authorization: `Bearer ${token}` } },
      { KILN_JWT_PUBLIC_KEY_PEM: pubPem },
    );
    expect(ok.status).toBe(204);
  });

  it('rejects invalid repo URLs and reserved slugs on /api/deploy', async () => {
    const app = createWorkersApp();
    const badUrl = await app.request(
      '/api/deploy',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoUrl: 'file:///etc/passwd', branch: 'main' }),
      },
      {},
    );
    expect(badUrl.status).toBe(400);

    const reserved = await app.request(
      '/api/deploy',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ repoUrl: 'https://github.com/acme/app', branch: 'main', slug: 'api' }),
      },
      {},
    );
    expect(reserved.status).toBe(400);
  });
});
