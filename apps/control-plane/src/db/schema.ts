import { pgTable, text, timestamp, integer, boolean } from 'drizzle-orm/pg-core';

export const snippets = pgTable('snippets', {
  id: text('id').primaryKey(),
  title: text('title').notNull(),
  language: text('language').notNull(),
  code: text('code').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
});

export const deployments = pgTable('deployments', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull(),
  repoUrl: text('repo_url').notNull(),
  branch: text('branch').notNull(),
  commitSha: text('commit_sha').notNull(),
  cacheKey: text('cache_key').notNull(),
  hostType: text('host_type').notNull(), // 'static' | 'container'
  status: text('status').notNull(),
  previewUrl: text('preview_url'),
  imageDigest: text('image_digest'),
  /** Retained ANSI log tail strictly capped at 64 KB (full logs optional in R2). */
  logTail: text('log_tail').notNull().default(''),
  logTruncated: boolean('log_truncated').notNull().default(false),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  errorMessage: text('error_message'),
});

export const runMetrics = pgTable('run_metrics', {
  id: text('id').primaryKey(),
  language: text('language').notNull(),
  backend: text('backend').notNull(),
  executionMode: text('execution_mode').notNull(),
  exitReason: text('exit_reason').notNull(),
  execMs: integer('exec_ms').notNull(),
  queueWaitMs: integer('queue_wait_ms').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
});
