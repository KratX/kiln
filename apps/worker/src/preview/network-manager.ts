import type Docker from 'dockerode';
import type { Logger } from 'pino';
import { KILN_LABELS } from '@kiln/shared';

/**
 * Manages isolated per-preview Docker bridge networks (allocated from 10.200.0.0/16
 * via daemon.json default-address-pools). Zero host ports are published; Caddy joins
 * the preview network to proxy over container DNS.
 */
export class PreviewNetworkManager {
  constructor(
    private readonly docker: Docker,
    private readonly caddyContainerName: string,
    private readonly logger: Logger,
  ) {}

  networkName(slug: string): string {
    return `kiln-preview-${slug}`;
  }

  async ensureNetwork(slug: string, deployId: string): Promise<string> {
    const name = this.networkName(slug);
    const existing = await this.findNetwork(name);
    if (existing) return name;

    await this.docker.createNetwork({
      Name: name,
      Driver: 'bridge',
      CheckDuplicate: true,
      Options: {
        'com.docker.network.bridge.enable_icc': 'false',
      },
      Labels: {
        [KILN_LABELS.managedBy]: KILN_LABELS.managedByValue,
        [KILN_LABELS.mode]: 'preview-net',
        [KILN_LABELS.slug]: slug,
        [KILN_LABELS.deployId]: deployId,
      },
    });
    return name;
  }

  async attachCaddy(networkName: string): Promise<void> {
    try {
      const network = this.docker.getNetwork(networkName);
      await network.connect({ Container: this.caddyContainerName });
    } catch (err) {
      // Ignore if Caddy is already connected or not running in quick-tunnel local mode.
      this.logger.debug({ err, networkName, caddy: this.caddyContainerName }, 'Caddy attach skipped');
    }
  }

  async removeNetwork(slug: string): Promise<void> {
    const name = this.networkName(slug);
    const net = await this.findNetwork(name);
    if (!net) return;

    const network = this.docker.getNetwork(net.Id);
    try {
      await network.disconnect({ Container: this.caddyContainerName, Force: true });
    } catch {
      // Already disconnected.
    }
    try {
      await network.remove();
    } catch (err) {
      this.logger.warn({ err, networkName: name }, 'Failed to remove preview network');
    }
  }

  async listKilnPreviewNetworks(): Promise<Docker.NetworkInspectInfo[]> {
    return this.docker.listNetworks({
      filters: {
        label: [
          `${KILN_LABELS.managedBy}=${KILN_LABELS.managedByValue}`,
          `${KILN_LABELS.mode}=preview-net`,
        ],
      },
    });
  }

  private async findNetwork(name: string): Promise<Docker.NetworkInspectInfo | undefined> {
    const list = await this.docker.listNetworks({ filters: { name: [name] } });
    return list.find((n) => n.Name === name);
  }
}
