import type { FastifyInstance } from 'fastify';

/**
 * Health check intentionally NEVER touches Neon Postgres so serverless Postgres
 * stays scaled to zero and preserves its 100 CU-hours/mo free-tier allowance.
 */
export function registerHealthRoutes(app: FastifyInstance): void {
  app.get('/healthz', async () => ({
    status: 'ok',
    service: 'kiln-control-plane',
    timestamp: new Date().toISOString(),
  }));
}
