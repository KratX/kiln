import { open, stat } from 'node:fs/promises';
import type { Logger } from 'pino';
import { ValidSlugSchema } from '@kiln/shared';

/**
 * Extracts a validated preview slug from a Host header matching `<slug>.<baseDomain>`.
 * Exported separately so unit tests verify parsing logic without touching disk.
 */
export function extractSlugFromHost(hostHeader: string | undefined, baseDomain: string): string | null {
  if (!hostHeader) return null;
  const host = hostHeader.split(':')[0]?.toLowerCase();
  const suffix = `.${baseDomain.toLowerCase()}`;
  if (!host || !host.endsWith(suffix)) return null;

  const candidate = host.slice(0, -suffix.length);
  if (candidate.includes('.')) return null; // Only match 1-level preview subdomains
  const parsed = ValidSlugSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

/**
 * Lightweight in-worker tailer for Caddy JSON access logs.
 * Updates lastActiveAt in memory (zero Upstash Redis / Neon Postgres reads).
 */
export class CaddyLogTailer {
  private readonly lastActiveMap = new Map<string, number>();
  private offset = 0;
  private timer?: NodeJS.Timeout;
  private partial = '';

  constructor(
    private readonly logPath: string,
    private readonly baseDomain: string | undefined,
    private readonly logger: Logger,
    private readonly pollIntervalMs = 5_000,
  ) {}

  start(): void {
    if (!this.baseDomain || this.timer) return;
    void this.seekToEnd();
    this.timer = setInterval(() => {
      void this.readNewLines();
    }, this.pollIntervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  touch(slug: string, timestampMs = Date.now()): void {
    this.lastActiveMap.set(slug, timestampMs);
  }

  getLastActive(slug: string): number | undefined {
    return this.lastActiveMap.get(slug);
  }

  delete(slug: string): void {
    this.lastActiveMap.delete(slug);
  }

  processJsonLine(line: string, nowMs = Date.now()): void {
    if (!this.baseDomain || !line.trim()) return;
    try {
      const entry = JSON.parse(line) as { request?: { host?: string } };
      const slug = extractSlugFromHost(entry.request?.host, this.baseDomain);
      if (slug) {
        this.touch(slug, nowMs);
      }
    } catch {
      // Ignore malformed/truncated lines safely.
    }
  }

  private async seekToEnd(): Promise<void> {
    try {
      const s = await stat(this.logPath);
      this.offset = s.size;
    } catch {
      this.offset = 0;
    }
  }

  private async readNewLines(): Promise<void> {
    try {
      const s = await stat(this.logPath);
      if (s.size < this.offset) {
        // Log rotated.
        this.offset = 0;
        this.partial = '';
      }
      if (s.size === this.offset) return;

      const handle = await open(this.logPath, 'r');
      try {
        const length = s.size - this.offset;
        const buf = Buffer.allocUnsafe(length);
        await handle.read(buf, 0, length, this.offset);
        this.offset = s.size;

        const combined = this.partial + buf.toString('utf8');
        const lines = combined.split('\n');
        this.partial = lines.pop() ?? '';
        for (const line of lines) {
          this.processJsonLine(line);
        }
      } finally {
        await handle.close();
      }
    } catch (err) {
      this.logger.debug({ err, logPath: this.logPath }, 'Access log tail tick skipped');
    }
  }
}
