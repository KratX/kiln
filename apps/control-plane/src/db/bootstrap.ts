import { neon } from '@neondatabase/serverless';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

function readDatabaseUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  const envPath = resolve(import.meta.dirname, '../../../../.env');
  if (existsSync(envPath)) {
    const content = readFileSync(envPath, 'utf8');
    const match = /^DATABASE_URL=(.+)$/m.exec(content);
    if (match?.[1]) return match[1].trim().replace(/^["']|["']$/g, '');
  }
  throw new Error('DATABASE_URL is not set in environment or .env');
}

async function bootstrap(): Promise<void> {
  const sql = neon(readDatabaseUrl());

  await sql`
    CREATE TABLE IF NOT EXISTS snippets (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      language TEXT NOT NULL,
      code TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS deployments (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL,
      repo_url TEXT NOT NULL,
      branch TEXT NOT NULL,
      commit_sha TEXT NOT NULL,
      cache_key TEXT NOT NULL,
      host_type TEXT NOT NULL,
      status TEXT NOT NULL,
      preview_url TEXT,
      image_digest TEXT,
      log_tail TEXT NOT NULL DEFAULT '',
      log_truncated BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ,
      error_message TEXT
    )
  `;

  await sql`
    CREATE INDEX IF NOT EXISTS idx_deployments_cache_key ON deployments (cache_key)
  `;

  await sql`
    CREATE TABLE IF NOT EXISTS run_metrics (
      id TEXT PRIMARY KEY,
      language TEXT NOT NULL,
      backend TEXT NOT NULL,
      execution_mode TEXT NOT NULL,
      exit_reason TEXT NOT NULL,
      exec_ms INTEGER NOT NULL,
      queue_wait_ms INTEGER NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `;

  const tables = await sql`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public'
      AND table_name IN ('snippets', 'deployments', 'run_metrics')
    ORDER BY table_name
  `;

  console.log('Neon schema ready:', tables.map((r) => r.table_name));
}

bootstrap().catch((err) => {
  console.error('Neon bootstrap failed:', err instanceof Error ? err.message : err);
  process.exit(1);
});
