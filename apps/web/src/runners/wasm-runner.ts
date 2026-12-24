import type { Language, RunRequest, RunResult } from '@kiln/shared';
import { MAX_OUTPUT_BYTES, truncateUtf8 } from '@kiln/shared';

const WORKER_TIMEOUT_MS = 5_000;

/**
 * Isolated zero-cost browser runner for JavaScript using a disposable Blob Web Worker.
 * Runs with no DOM, cookie, or localStorage access and hard-terminates on timeout.
 */
export async function runInBrowserWorker(request: RunRequest): Promise<RunResult> {
  if (request.language !== 'javascript') {
    throw new Error(`Browser worker does not natively support '${request.language}' yet`);
  }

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

      worker.onmessage = (ev: MessageEvent<{ exitCode: number; reason: RunResult['exitReason']; stdout: string; stderr: string }>) => {
        clearTimeout(timer);
        resolve(ev.data);
      };
      worker.onerror = (err) => {
        clearTimeout(timer);
        resolve({ exitCode: 1, reason: 'runtime_error', stdout: '', stderr: err.message + '\n' });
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

export function canRunInBrowser(language: Language): boolean {
  return language === 'javascript';
}

export const STARTER_CODE: Record<Language, string> = {
  python: `# Kiln — Mode A (Python 3 sandbox)
import sys

def fib(n):
    a, b = 0, 1
    for _ in range(n):
        a, b = b, a + b
    return a

print("Kiln Python 3 ready!")
print("fib(12) =", fib(12))
`,
  javascript: `// Kiln — Mode A (runs instantaneously in isolated Browser Worker or Server gVisor)
const nums = Array.from({ length: 8 }, (_, i) => i + 1);
const squares = nums.map((n) => n * n);
console.log("Kiln JS ready!");
console.log("Squares:", squares.join(", "));
`,
  typescript: `// Kiln — Mode A (Node 22 strip-types on Server gVisor)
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
  go: `// Kiln — Mode A (Go 1.24 on Server gVisor)
package main

import "fmt"

func main() {
    fmt.Println("Kiln Go 1.24 sandbox ready!")
}
`,
  cpp: `// Kiln — Mode A (C++20 g++ two-phase compile + run on Server gVisor)
#include <iostream>

int main() {
    std::cout << "Kiln C++20 sandbox ready!" << std::endl;
    return 0;
}
`,
};
