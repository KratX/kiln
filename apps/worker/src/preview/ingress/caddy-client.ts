import type { Logger } from 'pino';
import { ValidSlugSchema, type IngressRoute, type PreviewIngress } from '@kiln/shared';

export interface CaddyIngressOptions {
  readonly adminUrl: string;
  readonly baseDomain: string;
  readonly logger: Logger;
  readonly fetchFn?: typeof fetch;
}

/**
 * Dynamic Caddy v2 Admin API ingress adapter using keyed `@id` routes
 * (PUT/DELETE /id/preview-<slug>) to prevent array-index races and enable
 * self-healing route reconciliation after Caddy restarts.
 */
export class CaddyDuckDnsIngress implements PreviewIngress {
  readonly mode = 'caddy-duckdns' as const;
  private readonly adminUrl: string;
  private readonly baseDomain: string;
  private readonly logger: Logger;
  private readonly fetchFn: typeof fetch;

  constructor(options: CaddyIngressOptions) {
    this.adminUrl = options.adminUrl.replace(/\/+$/, '');
    this.baseDomain = options.baseDomain.toLowerCase();
    this.logger = options.logger;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  private routeId(slug: string): string {
    return `preview-${slug}`;
  }

  private buildRoutePayload(slug: string, internalTargetUrl: string) {
    const parsed = new URL(internalTargetUrl);
    const dial = parsed.port ? `${parsed.hostname}:${parsed.port}` : `${parsed.hostname}:80`;
    const host = `${slug}.${this.baseDomain}`;

    return {
      '@id': this.routeId(slug),
      match: [{ host: [host] }],
      handle: [
        {
          handler: 'reverse_proxy',
          upstreams: [{ dial }],
        },
      ],
      terminal: true,
    };
  }

  async register(rawSlug: string, internalTargetUrl: string): Promise<IngressRoute> {
    const slug = ValidSlugSchema.parse(rawSlug);
    const payload = this.buildRoutePayload(slug, internalTargetUrl);
    const id = this.routeId(slug);

    // Attempt idempotent update by @id first.
    const patchRes = await this.fetchFn(`${this.adminUrl}/id/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (patchRes.status === 404) {
      // Insert new keyed route at head of srv0 routes so it precedes the catch-all 404.
      const createRes = await this.fetchFn(
        `${this.adminUrl}/config/apps/http/servers/srv0/routes/0`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      if (!createRes.ok) {
        const body = await createRes.text().catch(() => '');
        throw new Error(`Caddy route create failed (${createRes.status}): ${body}`);
      }
    } else if (!patchRes.ok) {
      const body = await patchRes.text().catch(() => '');
      throw new Error(`Caddy route patch failed (${patchRes.status}): ${body}`);
    }

    return {
      slug,
      targetUrl: internalTargetUrl,
      publicUrl: `https://${slug}.${this.baseDomain}`,
    };
  }

  async remove(rawSlug: string): Promise<void> {
    const slug = ValidSlugSchema.parse(rawSlug);
    const res = await this.fetchFn(`${this.adminUrl}/id/${this.routeId(slug)}`, {
      method: 'DELETE',
    });
    if (res.status === 404) return;
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Caddy route delete failed (${res.status}): ${body}`);
    }
  }

  async reconcile(
    activeRoutes: readonly { slug: string; internalTargetUrl: string }[],
  ): Promise<void> {
    for (const route of activeRoutes) {
      try {
        await this.register(route.slug, route.internalTargetUrl);
      } catch (err) {
        this.logger.warn({ err, slug: route.slug }, 'Failed to reconcile Caddy route');
      }
    }
  }
}
