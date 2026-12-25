'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';

const SESSION_KEY = 'kiln:dev-notice-dismissed';

export function DevNoticeModal() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    try {
      if (!sessionStorage.getItem(SESSION_KEY)) {
        setOpen(true);
      }
    } catch {
      setOpen(true);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') dismiss();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const dismiss = () => {
    setOpen(false);
    try {
      sessionStorage.setItem(SESSION_KEY, '1');
    } catch {
      // Ignore storage errors in restricted browsing modes.
    }
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-sm"
      role="dialog"
      aria-modal="true"
      aria-labelledby="dev-notice-title"
      onClick={dismiss}
    >
      <div
        className="w-full max-w-md rounded-xl border border-zinc-800 bg-[#11141a] p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-400">
              <AlertTriangle className="h-4 w-4" />
            </span>
            <h2 id="dev-notice-title" className="text-sm font-semibold text-zinc-100">
              Site Under Active Development
            </h2>
          </div>
          <button
            type="button"
            onClick={dismiss}
            aria-label="Close notice"
            className="rounded-md p-1 text-zinc-500 hover:bg-zinc-800 hover:text-zinc-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-3 text-xs leading-relaxed text-zinc-300">
          Kiln is currently under active development, so some features may not work properly yet.
        </p>

        <ul className="mt-3 space-y-1.5 rounded-lg border border-zinc-800/80 bg-[#0d1015] p-3 text-xs text-zinc-400">
          <li>
            <span className="font-medium text-emerald-400">Working now:</span> JavaScript &amp; Python 3.12 (browser WASM), saved snippets, and static GitHub repo previews.
          </li>
          <li>
            <span className="font-medium text-amber-400">In progress:</span> TypeScript, Go, C++20, and full-stack container previews (require an online cloud worker node).
          </li>
        </ul>

        <div className="mt-4 flex justify-end">
          <button
            type="button"
            onClick={dismiss}
            className="rounded-md bg-amber-500 px-4 py-1.5 text-xs font-semibold text-zinc-950 transition hover:bg-amber-400"
          >
            Got it
          </button>
        </div>
      </div>
    </div>
  );
}
