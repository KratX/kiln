import { Writable } from 'node:stream';
import type Docker from 'dockerode';
import {
  MAX_OUTPUT_BYTES,
  RUNTIME_PROFILES,
  type CodeRunner,
  type ExitReason,
  type RunRequest,
  type RunResult,
  type SandboxRuntimeMode,
} from '@kiln/shared';
import type { WarmPoolManager } from './pool-manager.js';

interface BoundedCapture {
  readonly stream: Writable;
  text(): string;
  readonly isTruncated: () => boolean;
}

/**
 * Writable stream that caps buffered bytes in real time and triggers onLimit immediately
 * so a malicious 1 GB stdout flood cannot OOM the worker process.
 */
function createBoundedCapture(maxBytes: number, onLimit: () => void): BoundedCapture {
  const chunks: Buffer[] = [];
  let bytes = 0;
  let truncated = false;

  const stream = new Writable({
    write(chunk: Buffer | string, _enc, cb) {
      if (truncated) {
        cb();
        return;
      }
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      const remaining = maxBytes - bytes;
      if (buf.byteLength > remaining) {
        if (remaining > 0) {
          chunks.push(buf.subarray(0, remaining));
          bytes += remaining;
        }
        truncated = true;
        onLimit();
      } else {
        chunks.push(buf);
        bytes += buf.byteLength;
      }
      cb();
    },
  });

  return {
    stream,
    text: () => Buffer.concat(chunks).toString('utf8'),
    isTruncated: () => truncated,
  };
}

function createDiscardStream(): Writable {
  return new Writable({
    write(_chunk, _enc, cb) {
      cb();
    },
  });
}

export class DockerCodeRunner implements CodeRunner {
  readonly backend: 'gvisor' | 'runc';

  constructor(
    private readonly docker: Docker,
    private readonly pool: WarmPoolManager,
    runtimeMode: SandboxRuntimeMode,
  ) {
    this.backend = runtimeMode === 'runsc' ? 'gvisor' : 'runc';
  }

  supports(): boolean {
    return true;
  }

  async execute(request: RunRequest, externalSignal?: AbortSignal): Promise<RunResult> {
    const profile = RUNTIME_PROFILES[request.language];
    const queueStart = performance.now();
    const { container, executionMode } = await this.pool.acquire(request.language);
    const queueWaitMs = Math.round(performance.now() - queueStart);

    const execStart = performance.now();
    let timedOut = false;
    let outputExceeded = false;
    let killPromise: Promise<unknown> | undefined;

    const forceKill = (): void => {
      if (!killPromise) {
        killPromise = container.kill().catch(() => {
          // Already stopped.
        });
      }
    };

    const timeoutHandle = setTimeout(() => {
      timedOut = true;
      forceKill();
    }, profile.timeoutMs);

    const onExternalAbort = (): void => {
      timedOut = true;
      forceKill();
    };
    externalSignal?.addEventListener('abort', onExternalAbort, { once: true });

    try {
      // Write source safely into /tmp tmpfs via stdin + fixed argv `tee` (no shell interpolation).
      // Docker Engine's putArchive API rejects writes when ReadonlyRootfs: true even for tmpfs mounts.
      await this.writeSourceFile(container, `/tmp/${profile.sourceFilename}`, request.code);

      const runExec = async (
        cmd: readonly string[],
        stdin?: string,
      ): Promise<{
        stdout: string;
        stderr: string;
        stdoutTruncated: boolean;
        stderrTruncated: boolean;
        exitCode: number;
      }> => {
        const exec = await container.exec({
          Cmd: [...cmd],
          AttachStdout: true,
          AttachStderr: true,
          AttachStdin: stdin !== undefined,
          Tty: false,
          WorkingDir: '/tmp',
          User: '1000:1000',
        });

        const stream = await exec.start({
          hijack: stdin !== undefined,
          stdin: stdin !== undefined,
        });

        const out = createBoundedCapture(MAX_OUTPUT_BYTES, () => {
          outputExceeded = true;
          forceKill();
          stream.destroy();
        });
        const err = createBoundedCapture(MAX_OUTPUT_BYTES, () => {
          outputExceeded = true;
          forceKill();
          stream.destroy();
        });

        this.docker.modem.demuxStream(stream, out.stream, err.stream);

        if (stdin !== undefined) {
          stream.write(stdin);
          stream.end();
        }

        await new Promise<void>((resolve) => {
          stream.once('end', resolve);
          stream.once('close', resolve);
          stream.once('error', () => resolve());
        });

        const exitCode = await this.waitForExecExitCode(exec);
        return {
          stdout: out.text(),
          stderr: err.text(),
          stdoutTruncated: out.isTruncated(),
          stderrTruncated: err.isTruncated(),
          exitCode,
        };
      };

      let result: Awaited<ReturnType<typeof runExec>>;
      let exitReason: ExitReason;

      if (request.language === 'cpp') {
        // Two-step compile + run so compile errors are clearly reported.
        const compiled = await runExec(profile.entrypoint);
        if (timedOut || outputExceeded || compiled.exitCode !== 0) {
          result = compiled;
          exitReason = outputExceeded
            ? 'output_limit'
            : timedOut
              ? 'timeout'
              : 'compile_error';
        } else {
          result = await runExec(['/tmp/a.out'], request.stdin);
          exitReason = await this.classifyExit(container, result.exitCode, timedOut, outputExceeded);
        }
      } else {
        result = await runExec(profile.entrypoint, request.stdin);
        exitReason = await this.classifyExit(container, result.exitCode, timedOut, outputExceeded);
      }

      const execMs = Math.round(performance.now() - execStart);

      return {
        backend: this.backend,
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
        exitReason,
        executionMode,
        queueWaitMs,
        execMs,
        stdoutTruncated: result.stdoutTruncated,
        stderrTruncated: result.stderrTruncated,
      };
    } finally {
      clearTimeout(timeoutHandle);
      externalSignal?.removeEventListener('abort', onExternalAbort);
      // Single-use pool: ALWAYS destroy & replace asynchronously.
      this.pool.scheduleTeardown(container);
    }
  }

  private async writeSourceFile(
    container: Docker.Container,
    targetPath: string,
    contents: string,
  ): Promise<void> {
    const exec = await container.exec({
      Cmd: ['tee', targetPath],
      AttachStdin: true,
      AttachStdout: true,
      AttachStderr: true,
      Tty: false,
      WorkingDir: '/tmp',
      User: '1000:1000',
    });

    const stream = await exec.start({ hijack: true, stdin: true });
    const sink = createDiscardStream();
    const errCapture = createBoundedCapture(4096, () => {});
    this.docker.modem.demuxStream(stream, sink, errCapture.stream);

    stream.write(Buffer.from(contents, 'utf8'));
    stream.end();

    await new Promise<void>((resolve) => {
      stream.once('end', resolve);
      stream.once('close', resolve);
      stream.once('error', () => resolve());
    });

    const exitCode = await this.waitForExecExitCode(exec, 1);
    if (exitCode !== 0) {
      throw new Error(`Failed to write source file (${exitCode}): ${errCapture.text()}`);
    }
  }

  private async waitForExecExitCode(
    exec: Docker.Exec,
    fallbackCode = 137,
  ): Promise<number> {
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const inspect = await exec.inspect().catch(() => undefined);
      if (!inspect) return fallbackCode;
      if (inspect.ExitCode !== null && inspect.ExitCode !== undefined) {
        return inspect.ExitCode;
      }
      if (!inspect.Running) return fallbackCode;
      await new Promise((r) => setTimeout(r, 20));
    }
    return fallbackCode;
  }

  private async classifyExit(
    container: Docker.Container,
    exitCode: number,
    timedOut: boolean,
    outputExceeded: boolean,
  ): Promise<ExitReason> {
    if (outputExceeded) return 'output_limit';
    if (timedOut) return 'timeout';

    const state = await container.inspect().catch(() => undefined);
    if (state?.State?.OOMKilled || exitCode === 137) {
      return state?.State?.OOMKilled ? 'oom' : 'timeout';
    }
    return exitCode === 0 ? 'ok' : 'runtime_error';
  }
}
