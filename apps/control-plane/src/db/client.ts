import { neon } from '@neondatabase/serverless';
import { drizzle, type NeonHttpDatabase } from 'drizzle-orm/neon-http';
import * as schema from './schema.js';

export type KilnDatabase = NeonHttpDatabase<typeof schema>;

/**
 * Lazy Neon Postgres HTTP connector. Never invoked by /healthz so Neon
 * stays scaled to zero and preserves its 100 CU-hours/mo free-tier budget.
 */
export function createDatabase(databaseUrl: string | undefined): KilnDatabase | undefined {
  if (!databaseUrl) return undefined;
  const sql = neon(databaseUrl);
  return drizzle(sql, { schema });
}
