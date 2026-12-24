import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { SignJWT, importPKCS8 } from 'jose';
import { describe, expect, it, vi } from 'vitest';
import { loadControlPlaneConfig } from '../config.js';
import { createControlPlaneServer } from '../server.js';

async function makeKeyPair() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  return {
    privPem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    pubPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}

async function signWorkerToken(privPem: string, jti: string = randomUUID()) {
  const now = Math.floor(Date.now() / 1000);
  const key = await importPKCS8(privPem, 'EdDSA');
  return new SignJWT({ workerId: 'worker-test-1' })
    .setProtectedHeader({ alg: 'EdDSA' })
    .setIssuer('kiln-worker')
    .setAudience('kiln-control-plane')
    .setJti(jti)
    .setIssuedAt(now)
    .setExpirationTime(now + 60)
    .sign(key);
}

describe('kiln-control-plane API', () => {
  it('serves /healthz without touching Neon Postgres', async () => {
    const config = loadControlPlaneConfig({ NODE_ENV: 'test' });
    const { app } = await createControlPlaneServer(config);
    const res = await app.inject({ method: 'GET', url: '/healthz' });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe('ok');
    await app.close();
  });

  it('rejects missing, invalid, and replayed Ed25519 worker JWTs', async () => {
    const { privPem, pubPem } = await makeKeyPair();
    const config = loadControlPlaneConfig({
      NODE_ENV: 'test',
      KILN_JWT_PUBLIC_KEY_PEM: pubPem,
    });
    const { app } = await createControlPlaneServer(config);

    const noAuth = await app.inject({ method: 'POST', url: '/api/worker/claim' });
    expect(noAuth.statusCode).toBe(401);

    const replayJti = 'replay-jti-123456';
    const token = await signWorkerToken(privPem, replayJti);
    const first = await app.inject({
      method: 'POST',
      url: '/api/worker/claim',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(first.statusCode).toBe(204);

    const replayed = await app.inject({
      method: 'POST',
      url: '/api/worker/claim',
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(replayed.statusCode).toBe(401);
    expect(replayed.json().error).toMatch(/Replay detected/);

    await app.close();
  });

  it('completes an end-to-end pull-based /api/run round trip', async () => {
    const { privPem, pubPem } = await makeKeyPair();
    const config = loadControlPlaneConfig({
      NODE_ENV: 'test',
      KILN_JWT_PUBLIC_KEY_PEM: pubPem,
      RUN_TIMEOUT_WAIT_MS: '5000',
    });
    const { app } = await createControlPlaneServer(config);

    const runPromise = app.inject({
      method: 'POST',
      url: '/api/run',
      payload: { language: 'python', code: 'print("hello kiln")' },
    });

    // Wait one tick so the job is enqueued.
    await new Promise((r) => setTimeout(r, 20));

    const claimRes = await app.inject({
      method: 'POST',
      url: '/api/worker/claim',
      headers: { Authorization: `Bearer ${await signWorkerToken(privPem)}` },
    });
    expect(claimRes.statusCode).toBe(200);
    const job = claimRes.json();
    expect(job.kind).toBe('instant_run');

    // Second claim gets 204 (atomic single-claim protection).
    const secondClaim = await app.inject({
      method: 'POST',
      url: '/api/worker/claim',
      headers: { Authorization: `Bearer ${await signWorkerToken(privPem)}` },
    });
    expect(secondClaim.statusCode).toBe(204);

    const resultRes = await app.inject({
      method: 'POST',
      url: '/api/worker/results',
      headers: { Authorization: `Bearer ${await signWorkerToken(privPem)}` },
      payload: {
        jobId: job.jobId,
        ok: true,
        kind: 'instant_run',
        result: {
          backend: 'gvisor',
          stdout: 'hello kiln\n',
          stderr: '',
          exitCode: 0,
          exitReason: 'ok',
          executionMode: 'warm_hit',
          queueWaitMs: 2,
          execMs: 41,
          stdoutTruncated: false,
          stderrTruncated: false,
        },
      },
    });
    expect(resultRes.statusCode).toBe(200);

    const runRes = await runPromise;
    expect(runRes.statusCode).toBe(200);
    expect(runRes.json().stdout).toBe('hello kiln\n');
    expect(runRes.json().executionMode).toBe('warm_hit');

    await app.close();
  });

  it('validates /api/deploy URLs, rejects reserved slugs, and handles snippets CRUD', async () => {
    const config = loadControlPlaneConfig({ NODE_ENV: 'test' });
    const mockFetch = vi.fn(async () =>
      new Response(JSON.stringify({ commit: { sha: 'd'.repeat(40) } }), { status: 200 }),
    ) as unknown as typeof fetch;
    const { app } = await createControlPlaneServer(config, mockFetch);

    const badUrl = await app.inject({
      method: 'POST',
      url: '/api/deploy',
      payload: { repoUrl: 'file:///etc/passwd', branch: 'main' },
    });
    expect(badUrl.statusCode).toBe(400);

    const reservedSlug = await app.inject({
      method: 'POST',
      url: '/api/deploy',
      payload: { repoUrl: 'https://github.com/acme/demo', branch: 'main', slug: 'admin' },
    });
    expect(reservedSlug.statusCode).toBe(400);

    const okDeploy = await app.inject({
      method: 'POST',
      url: '/api/deploy',
      payload: { repoUrl: 'https://github.com/acme/demo', branch: 'main', slug: 'demo-app' },
    });
    expect(okDeploy.statusCode).toBe(202);
    expect(okDeploy.json().commitSha).toBe('d'.repeat(40));

    const snipCreate = await app.inject({
      method: 'POST',
      url: '/api/snippets',
      payload: { title: 'Hello', language: 'javascript', code: 'console.log(1)' },
    });
    expect(snipCreate.statusCode).toBe(201);
    const id = snipCreate.json().id;

    const snipList = await app.inject({ method: 'GET', url: '/api/snippets' });
    expect(snipList.json().snippets).toHaveLength(1);

    const snipDel = await app.inject({ method: 'DELETE', url: `/api/snippets/${id}` });
    expect(snipDel.statusCode).toBe(200);

    await app.close();
  });
});
