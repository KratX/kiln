'use client';

import { Copy, Trash2 } from 'lucide-react';

interface TerminalConsoleProps {
  title?: string;
  stdout: string;
  stderr: string;
  onClear?: () => void;
}

export function TerminalConsole({ title = 'Output', stdout, stderr, onClear }: TerminalConsoleProps) {
  const combined = [stdout, stderr].filter(Boolean).join('');

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-lg border border-zinc-800 bg-[#0d1015]">
      <div className="flex items-center justify-between border-b border-zinc-800 px-3 py-1.5 text-xs text-zinc-400">
        <span className="font-medium tracking-wide uppercase">{title}</span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => void navigator.clipboard?.writeText(combined)}
            className="rounded p-1 hover:bg-zinc-800 hover:text-zinc-200"
            title="Copy output"
          >
            <Copy className="h-3.5 w-3.5" />
          </button>
          {onClear && (
            <button
              type="button"
              onClick={onClear}
              className="rounded p-1 hover:bg-zinc-800 hover:text-zinc-200"
              title="Clear console"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
      </div>
      <div className="flex-1 overflow-auto p-3 font-mono text-xs leading-relaxed">
        {!stdout && !stderr && (
          <span className="text-zinc-500">Run code or start a deployment to stream output...</span>
        )}
        {stdout && <pre className="whitespace-pre-wrap text-zinc-100">{stdout}</pre>}
        {stderr && <pre className="mt-1 whitespace-pre-wrap text-amber-300">{stderr}</pre>}
      </div>
    </div>
  );
}
