import { randomUUID } from 'node:crypto';
import { SignJWT, importPKCS8 } from 'jose';
import { WORKER_JWT_MAX_TTL_SECONDS, WorkerTokenClaimsSchema } from '@kiln/shared';

export interface WorkerJwtOptions {
  readonly workerId: string;
  readonly privateKeyPem: string;
  readonly ttlSeconds?: number;
}

/**
 * Mints a short-lived Ed25519 JWT for outbound pull-loop calls to kiln-control-plane.
 */
export async function mintWorkerJwt(options: WorkerJwtOptions): Promise<string> {
  const ttlSeconds = Math.min(options.ttlSeconds ?? WORKER_JWT_MAX_TTL_SECONDS, WORKER_JWT_MAX_TTL_SECONDS);
  const now = Math.floor(Date.now() / 1000);
  const claims = WorkerTokenClaimsSchema.parse({
    iss: 'kiln-worker',
    aud: 'kiln-control-plane',
    workerId: options.workerId,
    jti: randomUUID(),
    iat: now,
    exp: now + ttlSeconds,
  });

  const privateKey = await importPKCS8(options.privateKeyPem, 'EdDSA');

  return new SignJWT({
    workerId: claims.workerId,
  })
    .setProtectedHeader({ alg: 'EdDSA' })
    .setIssuer(claims.iss)
    .setAudience(claims.aud)
    .setJti(claims.jti)
    .setIssuedAt(claims.iat)
    .setExpirationTime(claims.exp)
    .sign(privateKey);
}
