'use client';

import type { RunResult } from '@kiln/shared';
import { AlertTriangle, CheckCircle2, Clock, Cpu } from 'lucide-react';

interface TelemetryBarProps {
  result: RunResult | null;
  running: boolean;
}

export function TelemetryBar({ result, running }: TelemetryBarProps) {
  if (running) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-[#111318] px-3 py-1.5 text-xs text-amber-400">
        <Clock className="h-3.5 w-3.5 animate-spin" />
        <span>Executing inside isolated sandbox...</span>
      </div>
    );
  }
  if (!result) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-zinc-800 bg-[#111318] px-3 py-1.5 text-xs text-zinc-500">
        <Cpu className="h-3.5 w-3.5" />
        <span>Ready — Ctrl+Enter to run</span>
      </div>
    );
  }

  const isOk = result.exitReason === 'ok';
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-zinc-800 bg-[#111318] px-3 py-1.5 text-xs">
      <span className={`inline-flex items-center gap-1 font-medium ${isOk ? 'text-emerald-400' : 'text-rose-400'}`}>
        {isOk ? <CheckCircle2 className="h-3.5 w-3.5" /> : <AlertTriangle className="h-3.5 w-3.5" />}
        {result.exitReason} (exit {result.exitCode})
      </span>
      <span className="text-zinc-400">
        backend: <strong className="text-zinc-200">{result.backend}</strong>
      </span>
      <span className="text-zinc-400">
        mode: <strong className="text-zinc-200">{result.executionMode}</strong>
      </span>
      <span className="text-zinc-400">
        queue: <strong className="text-zinc-200">{result.queueWaitMs} ms</strong>
      </span>
      <span className="text-zinc-400">
        exec: <strong className="text-zinc-200">{result.execMs} ms</strong>
      </span>
      {(result.stdoutTruncated || result.stderrTruncated) && (
        <span className="text-amber-400">output truncated at 64 KB</span>
      )}
    </div>
  );
}
