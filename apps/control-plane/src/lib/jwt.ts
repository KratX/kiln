import { randomUUID } from 'node:crypto';
import { SignJWT, importPKCS8, importSPKI, jwtVerify } from 'jose';
import {
  STREAM_TOKEN_TTL_SECONDS,
  StreamTokenClaimsSchema,
  WorkerTokenClaimsSchema,
  type StreamTokenClaims,
  type WorkerTokenClaims,
} from '@kiln/shared';

/**
 * Verifies Ed25519 worker JWTs and blocks replay attacks using a bounded jti cache.
 */
export class WorkerAuthVerifier {
  private readonly seenJtis = new Map<string, number>();

  constructor(private readonly publicKeyPem: string | undefined) {}

  async verifyWorkerBearer(authHeader: string | undefined): Promise<WorkerTokenClaims> {
    if (!this.publicKeyPem) {
      throw new AuthError('Worker JWT public key is not configured', 503);
    }
    if (!authHeader?.startsWith('Bearer ')) {
      throw new AuthError('Missing Bearer token', 401);
    }
    const token = authHeader.slice('Bearer '.length).trim();
    const publicKey = await importSPKI(this.publicKeyPem, 'EdDSA');

    let payload: unknown;
    try {
      const verified = await jwtVerify(token, publicKey, {
        issuer: 'kiln-worker',
        audience: 'kiln-control-plane',
        algorithms: ['EdDSA'],
      });
      payload = verified.payload;
    } catch {
      throw new AuthError('Invalid or expired worker token', 401);
    }

    const parsed = WorkerTokenClaimsSchema.safeParse(payload);
    if (!parsed.success) {
      throw new AuthError('Malformed worker token claims', 401);
    }

    this.pruneExpired();
    if (this.seenJtis.has(parsed.data.jti)) {
      throw new AuthError('Replay detected: duplicate jti', 401);
    }
    this.seenJtis.set(parsed.data.jti, parsed.data.exp * 1000);
    return parsed.data;
  }

  async verifyStreamToken(token: string | undefined, expectedDeployId: string): Promise<StreamTokenClaims> {
    if (!this.publicKeyPem) {
      throw new AuthError('Stream token public key not configured', 503);
    }
    if (!token) {
      throw new AuthError('Missing stream token', 401);
    }
    const publicKey = await importSPKI(this.publicKeyPem, 'EdDSA');
    let payload: unknown;
    try {
      const verified = await jwtVerify(token, publicKey, {
        issuer: 'kiln-control-plane',
        audience: 'kiln-stream',
        algorithms: ['EdDSA'],
      });
      payload = verified.payload;
    } catch {
      throw new AuthError('Invalid or expired stream token', 401);
    }
    const claims = StreamTokenClaimsSchema.parse(payload);
    if (claims.deployId !== expectedDeployId) {
      throw new AuthError('Stream token does not match deployment', 403);
    }
    return claims;
  }

  private pruneExpired(): void {
    const now = Date.now();
    for (const [jti, expMs] of this.seenJtis.entries()) {
      if (expMs <= now) this.seenJtis.delete(jti);
    }
  }
}

export async function mintStreamToken(
  privateKeyPem: string,
  deployId: string,
  subject = 'anonymous',
): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const privateKey = await importPKCS8(privateKeyPem, 'EdDSA');
  return new SignJWT({ deployId })
    .setProtectedHeader({ alg: 'EdDSA' })
    .setIssuer('kiln-control-plane')
    .setAudience('kiln-stream')
    .setSubject(subject)
    .setJti(randomUUID())
    .setIssuedAt(now)
    .setExpirationTime(now + STREAM_TOKEN_TTL_SECONDS)
    .sign(privateKey);
}

export class AuthError extends Error {
  constructor(
    message: string,
    readonly statusCode: 401 | 403 | 503,
  ) {
    super(message);
  }
}
