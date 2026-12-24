import { spawn, type ChildProcess } from 'node:child_process';
import type { Logger } from 'pino';
import { ValidSlugSchema, type IngressRoute, type PreviewIngress } from '@kiln/shared';

const QUICK_TUNNEL_URL_REGEX = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/;

/**
 * Local-dev default PreviewIngress adapter using Cloudflare Quick Tunnels.
 * Zero domain/DNS setup, hides home IP, isolated random origin per preview.
 * (Note: Quick Tunnels have a 200 in-flight req cap and do not support SSE inside previews.)
 */
export class QuickTunnelIngress implements PreviewIngress {
  readonly mode = 'quick-tunnel' as const;
  private readonly tunnels = new Map<string, ChildProcess>();

  constructor(
    private readonly logger: Logger,
    private readonly startupTimeoutMs = 20_000,
  ) {}

  async register(rawSlug: string, internalTargetUrl: string): Promise<IngressRoute> {
    const slug = ValidSlugSchema.parse(rawSlug);
    await this.remove(slug);

    const child = spawn('cloudflared', ['tunnel', '--url', internalTargetUrl, '--no-autoupdate'], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    this.tunnels.set(slug, child);

    const publicUrl = await new Promise<string>((resolve, reject) => {
      let settled = false;
      let buffer = '';

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        child.kill('SIGTERM');
        this.tunnels.delete(slug);
        reject(new Error(`Timed out waiting for cloudflared quick tunnel URL for '${slug}'`));
      }, this.startupTimeoutMs);

      const handleChunk = (chunk: Buffer): void => {
        if (settled) return;
        buffer += chunk.toString('utf8');
        const match = QUICK_TUNNEL_URL_REGEX.exec(buffer);
        if (match) {
          settled = true;
          clearTimeout(timer);
          resolve(match[0]);
        }
      };

      child.stdout?.on('data', handleChunk);
      child.stderr?.on('data', handleChunk);

      child.once('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.tunnels.delete(slug);
        reject(new Error(`Failed to spawn cloudflared: ${err.message}`));
      });

      child.once('exit', (code) => {
        this.tunnels.delete(slug);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`cloudflared exited early (code ${code ?? 'unknown'})`));
        }
      });
    });

    this.logger.info({ slug, publicUrl }, 'Quick tunnel registered');
    return { slug, targetUrl: internalTargetUrl, publicUrl };
  }

  async remove(rawSlug: string): Promise<void> {
    const slug = ValidSlugSchema.parse(rawSlug);
    const child = this.tunnels.get(slug);
    if (!child) return;
    this.tunnels.delete(slug);
    child.kill('SIGTERM');
  }

  async closeAll(): Promise<void> {
    for (const [slug, child] of this.tunnels.entries()) {
      child.kill('SIGTERM');
      this.tunnels.delete(slug);
    }
  }
}
