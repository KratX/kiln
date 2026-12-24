import { statfs } from 'node:fs/promises';
import type Docker from 'dockerode';
import type { Logger } from 'pino';
import { DISK_PAUSE_PERCENT, ImageDigestRefSchema } from '@kiln/shared';

export interface ImagePullerOptions {
  readonly docker: Docker;
  readonly logger: Logger;
  readonly ghcrUsername?: string;
  readonly ghcrToken?: string;
  readonly getDiskUsedPercent?: () => Promise<number>;
}

/**
 * Pulls OCI preview images strictly by immutable @sha256 digest and enforces
 * a disk high-water pause so large images cannot fill the worker VM.
 */
export class ImagePuller {
  private readonly docker: Docker;
  private readonly logger: Logger;
  private readonly authConfig?: Docker.AuthConfig;
  private readonly getDiskUsedPercentFn: () => Promise<number>;

  constructor(options: ImagePullerOptions) {
    this.docker = options.docker;
    this.logger = options.logger;
    if (options.ghcrUsername && options.ghcrToken) {
      this.authConfig = {
        username: options.ghcrUsername,
        password: options.ghcrToken,
        serveraddress: 'ghcr.io',
      };
    }
    this.getDiskUsedPercentFn =
      options.getDiskUsedPercent ?? (() => defaultDiskUsedPercent());
  }

  async pullByDigest(imageDigest: string): Promise<string> {
    const pinned = ImageDigestRefSchema.parse(imageDigest);
    const diskUsed = await this.getDiskUsedPercentFn();
    if (diskUsed >= DISK_PAUSE_PERCENT) {
      throw new Error(
        `Disk usage at ${diskUsed.toFixed(1)}% (>= ${DISK_PAUSE_PERCENT}% cap); pausing preview pulls`,
      );
    }

    this.logger.info({ imageDigest: pinned }, 'Pulling digest-pinned preview image');
    const stream = await this.docker.pull(pinned, this.authConfig ? { authconfig: this.authConfig } : {});
    await new Promise<void>((resolve, reject) => {
      this.docker.modem.followProgress(stream, (err: Error | null) => {
        if (err) reject(err);
        else resolve();
      });
    });
    return pinned;
  }

  async getDiskUsedPercent(): Promise<number> {
    return this.getDiskUsedPercentFn();
  }
}

export async function defaultDiskUsedPercent(): Promise<number> {
  try {
    const stats = await statfs(process.cwd());
    const total = stats.blocks * stats.bsize;
    const free = stats.bfree * stats.bsize;
    if (total <= 0) return 0;
    return Math.max(0, Math.min(100, ((total - free) / total) * 100));
  } catch {
    return 0;
  }
}
