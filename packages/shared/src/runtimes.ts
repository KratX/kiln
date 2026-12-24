import { z } from 'zod';

export const LanguageSchema = z.enum(['python', 'javascript', 'typescript', 'go', 'cpp']);
export type Language = z.infer<typeof LanguageSchema>;

export const SandboxRuntimeModeSchema = z.enum(['runsc', 'runc']);
export type SandboxRuntimeMode = z.infer<typeof SandboxRuntimeModeSchema>;

export interface RuntimeProfile {
  readonly language: Language;
  readonly image: string;
  readonly compiled: boolean;
  readonly wasmSupported: boolean;
  /** Container memory cap in bytes. Must equal memorySwapBytes to disable swap. */
  readonly memoryBytes: number;
  readonly memorySwapBytes: number;
  /** Integer nanoseconds for Docker HostConfig.NanoCpus (e.g. 500_000_000 = 0.5 vCPU). */
  readonly nanoCpus: number;
  readonly pidsLimit: number;
  readonly tmpfsMountOpts: string;
  readonly timeoutMs: number;
  readonly warmPoolTargetProfileA: number;
  readonly warmPoolTargetProfileB: number;
  /** Fixed filename written inside /tmp before executing the fixed entrypoint. */
  readonly sourceFilename: string;
  /** Fixed argv entrypoint (never interpolated via `sh -c`). */
  readonly entrypoint: readonly string[];
}

const MB = 1024 * 1024;

export const RUNTIME_PROFILES: Record<Language, RuntimeProfile> = {
  python: {
    language: 'python',
    image: 'python:3.12-alpine',
    compiled: false,
    wasmSupported: true,
    memoryBytes: 128 * MB,
    memorySwapBytes: 128 * MB,
    nanoCpus: 500_000_000,
    pidsLimit: 32,
    tmpfsMountOpts: 'rw,nosuid,nodev,noexec,size=16m',
    timeoutMs: 5_000,
    warmPoolTargetProfileA: 1,
    warmPoolTargetProfileB: 2,
    sourceFilename: 'main.py',
    entrypoint: ['python3', '-u', '/tmp/main.py'],
  },
  javascript: {
    language: 'javascript',
    image: 'node:22-alpine',
    compiled: false,
    wasmSupported: true,
    memoryBytes: 192 * MB,
    memorySwapBytes: 192 * MB,
    nanoCpus: 500_000_000,
    pidsLimit: 48,
    tmpfsMountOpts: 'rw,nosuid,nodev,noexec,size=16m',
    timeoutMs: 5_000,
    warmPoolTargetProfileA: 1,
    warmPoolTargetProfileB: 2,
    sourceFilename: 'main.mjs',
    entrypoint: ['node', '/tmp/main.mjs'],
  },
  typescript: {
    language: 'typescript',
    image: 'node:22-alpine',
    compiled: false,
    wasmSupported: true,
    memoryBytes: 192 * MB,
    memorySwapBytes: 192 * MB,
    nanoCpus: 500_000_000,
    pidsLimit: 48,
    tmpfsMountOpts: 'rw,nosuid,nodev,noexec,size=16m',
    timeoutMs: 5_000,
    warmPoolTargetProfileA: 0,
    warmPoolTargetProfileB: 1,
    sourceFilename: 'main.ts',
    entrypoint: ['node', '--experimental-strip-types', '/tmp/main.ts'],
  },
  go: {
    language: 'go',
    image: 'golang:1.24-alpine',
    compiled: true,
    wasmSupported: false,
    memoryBytes: 256 * MB,
    memorySwapBytes: 256 * MB,
    nanoCpus: 1_000_000_000,
    pidsLimit: 64,
    tmpfsMountOpts: 'rw,nosuid,nodev,exec,size=64m',
    timeoutMs: 8_000,
    warmPoolTargetProfileA: 0,
    warmPoolTargetProfileB: 1,
    sourceFilename: 'main.go',
    entrypoint: ['go', 'run', '/tmp/main.go'],
  },
  cpp: {
    language: 'cpp',
    image: 'gcc:14-bookworm',
    compiled: true,
    wasmSupported: false,
    memoryBytes: 256 * MB,
    memorySwapBytes: 256 * MB,
    nanoCpus: 1_000_000_000,
    pidsLimit: 64,
    tmpfsMountOpts: 'rw,nosuid,nodev,exec,size=64m',
    timeoutMs: 8_000,
    warmPoolTargetProfileA: 0,
    warmPoolTargetProfileB: 1,
    sourceFilename: 'main.cpp',
    entrypoint: ['g++', '-O2', '-std=c++20', '/tmp/main.cpp', '-o', '/tmp/a.out'],
  },
};
