import type { Language, RunRequest, RunResult } from '@kiln/shared';
import { MAX_OUTPUT_BYTES, truncateUtf8 } from '@kiln/shared';

const WORKER_TIMEOUT_MS = 5_000;
const PYODIDE_INIT_TIMEOUT_MS = 30_000;
const PYODIDE_BASE_URL = 'https://cdn.jsdelivr.net/pyodide/v0.27.7/full/';

/**
 * Isolated zero-cost browser runners:
 *  - JavaScript: disposable Blob Web Worker (no DOM, cookie, or localStorage access)
 *  - Python 3.12: warm-reused Pyodide WebAssembly Worker (lazy-loaded from jsDelivr CDN)
 */
export async function runInBrowserWorker(request: RunRequest): Promise<RunResult> {
  if (request.language === 'javascript') {
    return runJsInWorker(request);
  }
  if (request.language === 'python') {
    return runPythonInPyodideWorker(request);
  }
  throw new Error(`Browser worker does not natively support '${request.language}' yet`);
}

export function canRunInBrowser(language: Language): boolean {
  return language === 'javascript' || language === 'python';
}

async function runJsInWorker(request: RunRequest): Promise<RunResult> {
  const start = performance.now();
  const workerSource = `
    const MAX = ${MAX_OUTPUT_BYTES};
    let outBuf = "";
    let errBuf = "";
    const push = (isErr, args) => {
      const line = args.map((v) => {
        if (typeof v === "string") return v;
        try { return JSON.stringify(v, null, 2); } catch { return String(v); }
      }).join(" ") + "\\n";
      if (isErr) {
        if (errBuf.length < MAX + 64) errBuf += line;
      } else {
        if (outBuf.length < MAX + 64) outBuf += line;
      }
      if (outBuf.length > MAX || errBuf.length > MAX) {
        self.postMessage({ done: true, exitCode: 137, reason: "output_limit", stdout: outBuf, stderr: errBuf });
        self.close();
      }
    };
    const console = {
      log: (...a) => push(false, a),
      info: (...a) => push(false, a),
      warn: (...a) => push(true, a),
      error: (...a) => push(true, a),
    };
    self.onmessage = async (ev) => {
      try {
        const fn = new Function("console", "stdin", '"use strict"; return (async () => {\\n' + ev.data.code + '\\n})();');
        await fn(console, ev.data.stdin ?? "");
        self.postMessage({ done: true, exitCode: 0, reason: "ok", stdout: outBuf, stderr: errBuf });
      } catch (err) {
        push(true, [err && err.stack ? err.stack : String(err)]);
        self.postMessage({ done: true, exitCode: 1, reason: "runtime_error", stdout: outBuf, stderr: errBuf });
      }
    };
  `;

  const blobUrl = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
  const worker = new Worker(blobUrl);

  try {
    const outcome = await new Promise<{
      exitCode: number;
      reason: RunResult['exitReason'];
      stdout: string;
      stderr: string;
    }>((resolve) => {
      const timer = setTimeout(() => {
        worker.terminate();
        resolve({ exitCode: 137, reason: 'timeout', stdout: '', stderr: 'Execution timed out (5000 ms).\n' });
      }, WORKER_TIMEOUT_MS);

      worker.onmessage = (
        ev: MessageEvent<{ exitCode: number; reason: RunResult['exitReason']; stdout: string; stderr: string }>,
      ) => {
        clearTimeout(timer);
        resolve(ev.data);
      };
      worker.onerror = (err) => {
        clearTimeout(timer);
        resolve({ exitCode: 1, reason: 'runtime_error', stdout: '', stderr: `${err.message}\n` });
      };
      worker.postMessage({ code: request.code, stdin: request.stdin });
    });

    const out = truncateUtf8(outcome.stdout, MAX_OUTPUT_BYTES);
    const err = truncateUtf8(outcome.stderr, MAX_OUTPUT_BYTES);

    return {
      backend: 'wasm',
      stdout: out.text,
      stderr: err.text,
      exitCode: outcome.exitCode,
      exitReason: outcome.reason,
      executionMode: 'browser_wasm',
      queueWaitMs: 0,
      execMs: Math.round(performance.now() - start),
      stdoutTruncated: out.truncated,
      stderrTruncated: err.truncated,
    };
  } finally {
    worker.terminate();
    URL.revokeObjectURL(blobUrl);
  }
}

// ---------------------------------------------------------------------------
// Warm-reused Pyodide (WebAssembly Python 3.12) Worker
// ---------------------------------------------------------------------------

let pyodideWorker: Worker | null = null;
let pyodideReady = false;
let pyodideBlobUrl: string | null = null;

function destroyPyodideWorker(): void {
  if (pyodideWorker) {
    pyodideWorker.terminate();
    pyodideWorker = null;
  }
  if (pyodideBlobUrl) {
    URL.revokeObjectURL(pyodideBlobUrl);
    pyodideBlobUrl = null;
  }
  pyodideReady = false;
}

function getOrCreatePyodideWorker(): { worker: Worker; wasWarm: boolean } {
  if (pyodideWorker) {
    return { worker: pyodideWorker, wasWarm: pyodideReady };
  }

  const workerSource = `
    importScripts("${PYODIDE_BASE_URL}pyodide.js");
    const MAX = ${MAX_OUTPUT_BYTES};
    let pyodide = null;
    let initPromise = null;

    async function ensureReady() {
      if (pyodide) return pyodide;
      if (!initPromise) {
        initPromise = loadPyodide({ indexURL: "${PYODIDE_BASE_URL}" }).then((p) => {
          pyodide = p;
          self.postMessage({ type: "ready" });
          return p;
        });
      }
      return initPromise;
    }

    self.onmessage = async (ev) => {
      const { code, stdin } = ev.data;
      let outBuf = "";
      let errBuf = "";
      let exceeded = false;
      try {
        const p = await ensureReady();
        p.setStdout({
          batched: (s) => {
            if (exceeded) return;
            if (outBuf.length < MAX + 64) outBuf += s + "\\n";
            if (outBuf.length > MAX) exceeded = true;
          },
        });
        p.setStderr({
          batched: (s) => {
            if (exceeded) return;
            if (errBuf.length < MAX + 64) errBuf += s + "\\n";
            if (errBuf.length > MAX) exceeded = true;
          },
        });
        p.globals.set("__kiln_stdin__", stdin || "");
        p.globals.set("__kiln_code__", code);
        await p.runPythonAsync(\`
import io, sys
sys.stdin = io.StringIO(__kiln_stdin__)
_kiln_ns = {"__name__": "__main__"}
exec(compile(__kiln_code__, "<kiln>", "exec"), _kiln_ns)
\`);
        if (exceeded) {
          self.postMessage({ type: "done", exitCode: 137, reason: "output_limit", stdout: outBuf, stderr: errBuf });
        } else {
          self.postMessage({ type: "done", exitCode: 0, reason: "ok", stdout: outBuf, stderr: errBuf });
        }
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        errBuf += msg.endsWith("\\n") ? msg : msg + "\\n";
        self.postMessage({ type: "done", exitCode: 1, reason: "runtime_error", stdout: outBuf, stderr: errBuf });
      }
    };
  `;

  pyodideBlobUrl = URL.createObjectURL(new Blob([workerSource], { type: 'text/javascript' }));
  pyodideWorker = new Worker(pyodideBlobUrl);
  pyodideReady = false;
  return { worker: pyodideWorker, wasWarm: false };
}

async function runPythonInPyodideWorker(request: RunRequest): Promise<RunResult> {
  const { worker, wasWarm } = getOrCreatePyodideWorker();
  const initStart = performance.now();
  let execStart = initStart;

  const outcome = await new Promise<{
    exitCode: number;
    reason: RunResult['exitReason'];
    stdout: string;
    stderr: string;
    killed: boolean;
  }>((resolve) => {
    let execTimer: ReturnType<typeof setTimeout> | undefined;
    let initTimer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;

    const finish = (res: {
      exitCode: number;
      reason: RunResult['exitReason'];
      stdout: string;
      stderr: string;
      killed: boolean;
    }) => {
      if (settled) return;
      settled = true;
      if (execTimer) clearTimeout(execTimer);
      if (initTimer) clearTimeout(initTimer);
      worker.removeEventListener('message', onMessage);
      worker.removeEventListener('error', onError);
      resolve(res);
    };

    const startExecTimer = () => {
      execStart = performance.now();
      execTimer = setTimeout(() => {
        destroyPyodideWorker();
        finish({
          exitCode: 137,
          reason: 'timeout',
          stdout: '',
          stderr: 'Execution timed out (5000 ms).\n',
          killed: true,
        });
      }, WORKER_TIMEOUT_MS);
    };

    const onMessage = (
      ev: MessageEvent<
        | { type: 'ready' }
        | { type: 'done'; exitCode: number; reason: RunResult['exitReason']; stdout: string; stderr: string }
      >,
    ) => {
      if (ev.data.type === 'ready') {
        pyodideReady = true;
        if (initTimer) clearTimeout(initTimer);
        startExecTimer();
        return;
      }
      if (ev.data.type === 'done') {
        finish({
          exitCode: ev.data.exitCode,
          reason: ev.data.reason,
          stdout: ev.data.stdout,
          stderr: ev.data.stderr,
          killed: false,
        });
      }
    };

    const onError = (err: ErrorEvent) => {
      destroyPyodideWorker();
      finish({
        exitCode: 1,
        reason: 'runtime_error',
        stdout: '',
        stderr: `${err.message || 'Pyodide worker failed'}\n`,
        killed: true,
      });
    };

    worker.addEventListener('message', onMessage);
    worker.addEventListener('error', onError);

    if (wasWarm) {
      startExecTimer();
    } else {
      initTimer = setTimeout(() => {
        destroyPyodideWorker();
        finish({
          exitCode: 137,
          reason: 'timeout',
          stdout: '',
          stderr: 'Timed out loading Python WASM runtime from CDN.\n',
          killed: true,
        });
      }, PYODIDE_INIT_TIMEOUT_MS);
    }

    worker.postMessage({ code: request.code, stdin: request.stdin ?? '' });
  });

  const out = truncateUtf8(outcome.stdout, MAX_OUTPUT_BYTES);
  const err = truncateUtf8(outcome.stderr, MAX_OUTPUT_BYTES);
  const queueWaitMs = Math.max(0, Math.round(execStart - initStart));
  const execMs = Math.max(0, Math.round(performance.now() - execStart));

  return {
    backend: 'wasm',
    stdout: out.text,
    stderr: err.text,
    exitCode: outcome.exitCode,
    exitReason: outcome.reason,
    executionMode: wasWarm ? 'warm_hit' : 'browser_wasm',
    queueWaitMs,
    execMs,
    stdoutTruncated: out.truncated,
    stderrTruncated: err.truncated,
  };
}

export const STARTER_CODE: Record<Language, string> = {
  python: `# Kiln — Mode A (runs 24/7 in Browser WASM Pyodide, or switch to Server Sandbox gVisor!)
def fib(n):
    a, b = 0, 1
    for _ in range(n):
        a, b = b, a + b
    return a

print("Kiln Python 3.12 (WASM) ready!")
print("fib(12) =", fib(12))
`,
  javascript: `// Kiln — Mode A (runs 24/7 in isolated Browser Worker, or switch to Server Sandbox gVisor)
const nums = Array.from({ length: 8 }, (_, i) => i + 1);
const squares = nums.map((n) => n * n);
console.log("Kiln JS ready!");
console.log("Squares:", squares.join(", "));
`,
  typescript: `// Kiln — Mode A (Node 22 strip-types on Server Sandbox gVisor)
interface BuildInfo {
  engine: string;
  isolation: string;
}

const info: BuildInfo = {
  engine: "Kiln",
  isolation: "gVisor (runsc)",
};

console.log(JSON.stringify(info, null, 2));
`,
  go: `// Kiln — Mode A (Go 1.24 on Server Sandbox gVisor)
package main

import "fmt"

func main() {
    fmt.Println("Kiln Go 1.24 sandbox ready!")
}
`,
  cpp: `// Kiln — Mode A (C++20 g++ two-phase compile + run on Server Sandbox gVisor)
#include <iostream>

int main() {
    std::cout << "Kiln C++20 sandbox ready!" << std::endl;
    return 0;
}
`,
};
