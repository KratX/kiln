import type Docker from 'dockerode';
import {
  KILN_LABELS,
  type RuntimeProfile,
  type SandboxRuntimeMode,
  type WorkerProfileCaps,
} from '@kiln/shared';

/**
 * Builds hardened Docker HostConfig for Mode A ("Fast Path") instant containers.
 * Fixes v1 Docker API bugs: ReadonlyRootfs, MemorySwap === Memory, integer NanoCpus.
 */
export function buildInstantHostConfig(
  profile: RuntimeProfile,
  runtimeMode: SandboxRuntimeMode,
): Docker.HostConfig {
  return {
    Runtime: runtimeMode === 'runsc' ? 'runsc' : undefined,
    NetworkMode: 'none',
    ReadonlyRootfs: true,
    Tmpfs: {
      '/tmp': profile.tmpfsMountOpts,
    },
    CapDrop: ['ALL'],
    SecurityOpt: ['no-new-privileges:true'],
    Memory: profile.memoryBytes,
    MemorySwap: profile.memorySwapBytes, // Equals Memory -> disables swap completely
    NanoCpus: profile.nanoCpus,
    PidsLimit: profile.pidsLimit,
    OomKillDisable: false,
    LogConfig: {
      Type: 'json-file',
      Config: { 'max-size': '1m', 'max-file': '1' },
    },
  };
}

export function buildInstantLabels(language: RuntimeProfile['language']): Record<string, string> {
  return {
    [KILN_LABELS.managedBy]: KILN_LABELS.managedByValue,
    [KILN_LABELS.mode]: 'instant',
    [KILN_LABELS.lang]: language,
    [KILN_LABELS.createdAt]: new Date().toISOString(),
  };
}

/**
 * Builds hardened Docker HostConfig for Mode B ("Build Path") full-stack preview containers.
 * Zero host ports are published; Caddy connects via an isolated per-preview bridge network.
 */
export function buildPreviewHostConfig(
  caps: WorkerProfileCaps,
  runtimeMode: SandboxRuntimeMode,
  networkName: string,
): Docker.HostConfig {
  return {
    Runtime: runtimeMode === 'runsc' ? 'runsc' : undefined,
    NetworkMode: networkName,
    // No PortBindings — Caddy proxies over container DNS on the isolated preview bridge.
    CapDrop: ['ALL'],
    SecurityOpt: ['no-new-privileges:true'],
    Memory: caps.previewMemoryBytes,
    MemorySwap: caps.previewMemoryBytes, // Disable swap
    NanoCpus: caps.previewNanoCpus,
    PidsLimit: caps.previewPidsLimit,
    OomKillDisable: false,
    LogConfig: {
      Type: 'json-file',
      Config: { 'max-size': '5m', 'max-file': '2' },
    },
  };
}

export function buildPreviewLabels(meta: {
  slug: string;
  deployId: string;
  commitSha: string;
  expiresAt: string;
}): Record<string, string> {
  return {
    [KILN_LABELS.managedBy]: KILN_LABELS.managedByValue,
    [KILN_LABELS.mode]: 'preview',
    [KILN_LABELS.slug]: meta.slug,
    [KILN_LABELS.deployId]: meta.deployId,
    [KILN_LABELS.commitSha]: meta.commitSha,
    [KILN_LABELS.createdAt]: new Date().toISOString(),
    [KILN_LABELS.expiresAt]: meta.expiresAt,
  };
}
