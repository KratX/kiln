'use client';

import { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';

const SESSION_KEY = 'kiln:dev-notice-dismissed';

export function DevNoticeModal() {
  const [mounted, setMounted] = useState(false);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    try {
      if (sessionStorage.getItem(SESSION_KEY)) return;
    } catch {
      // Proceed if sessionStorage is unavailable.
    }

    let timer: ReturnType<typeof setTimeout> | undefined;

    const showAfterLoad = () => {
      timer = setTimeout(() => {
        setMounted(true);
        requestAnimationFrame(() => setVisible(true));
      }, 150);
    };

    if (document.readyState === 'complete') {
      showAfterLoad();
    } else {
      window.addEventListener('load', showAfterLoad, { once: true });
    }

    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('load', showAfterLoad);
    };
  }, []);

  const dismiss = () => {
    setVisible(false);
    setTimeout(() => setMounted(false), 200);
    try {
      sessionStorage.setItem(SESSION_KEY, '1');
    } catch {
      // Ignore storage errors in restricted browsing modes.
    }
  };

  if (!mounted) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className={`fixed left-1/2 top-[30%] z-50 flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2.5 rounded-lg border border-amber-500/30 bg-[#151820]/95 px-4 py-2.5 text-xs text-zinc-200 shadow-2xl backdrop-blur-sm transition-all duration-200 ease-out ${
        visible ? 'translate-y-0 scale-100 opacity-100' : '-translate-y-3 scale-95 opacity-0'
      }`}
    >
      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-400" />
      <span>This site is under development — some features may not work properly yet.</span>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss notification"
        className="ml-1 rounded p-0.5 text-zinc-400 transition hover:bg-zinc-800 hover:text-zinc-100"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
