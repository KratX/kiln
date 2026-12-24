import type { Logger } from 'pino';
import type { PreviewIngress } from '@kiln/shared';
import type { WorkerConfig } from '../../config.js';
import { CaddyDuckDnsIngress } from './caddy-client.js';
import { QuickTunnelIngress } from './quick-tunnel.js';

export { CaddyDuckDnsIngress } from './caddy-client.js';
export { QuickTunnelIngress } from './quick-tunnel.js';

export function createPreviewIngress(config: WorkerConfig, logger: Logger): PreviewIngress {
  switch (config.ingressMode) {
    case 'caddy-duckdns':
      return new CaddyDuckDnsIngress({
        adminUrl: config.caddyAdminUrl,
        baseDomain: config.duckDnsDomain!,
        logger,
      });
    case 'cf-tunnel':
      // Uses the same keyed @id Caddy route engine behind a Cloudflare Named Tunnel.
      return new CaddyDuckDnsIngress({
        adminUrl: config.caddyAdminUrl,
        baseDomain: config.cfTunnelBaseDomain!,
        logger,
      });
    case 'quick-tunnel':
    default:
      return new QuickTunnelIngress(logger);
  }
}
