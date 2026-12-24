'use client';

import { ExternalLink, Globe, ShieldCheck } from 'lucide-react';

interface PreviewFrameProps {
  previewUrl: string | null;
  hostType?: 'static' | 'container';
}

export function PreviewFrame({ previewUrl, hostType }: PreviewFrameProps) {
  if (!previewUrl) {
    return (
      <div className="flex h-full flex-col items-center justify-center rounded-lg border border-dashed border-zinc-800 bg-[#0d1015] text-center text-zinc-500">
        <Globe className="mb-2 h-6 w-6 text-zinc-600" />
        <p className="text-sm font-medium text-zinc-400">No active preview</p>
        <p className="mt-1 max-w-xs text-xs">
          Submit a public GitHub repo URL to bake a static Cloudflare Pages preview or a gVisor container preview.
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col overflow-hidden rounded-lg border border-zinc-800 bg-[#0d1015]">
      <div className="flex items-center justify-between gap-2 border-b border-zinc-800 px-3 py-1.5 text-xs">
        <div className="flex min-w-0 items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded bg-emerald-500/10 px-1.5 py-0.5 font-medium text-emerald-400">
            <ShieldCheck className="h-3 w-3" />
            {hostType === 'static' ? 'Pages Static' : 'gVisor Container'}
          </span>
          <span className="truncate font-mono text-zinc-300">{previewUrl}</span>
        </div>
        <a
          href={previewUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-zinc-300 hover:bg-zinc-800"
        >
          Open
          <ExternalLink className="h-3 w-3" />
        </a>
      </div>
      {/* Intentionally omits allow-same-origin alongside allow-scripts for untrusted previews. */}
      <iframe
        title="Kiln Preview"
        src={previewUrl}
        sandbox="allow-scripts allow-forms allow-popups"
        referrerPolicy="no-referrer"
        className="h-full w-full flex-1 bg-white"
      />
    </div>
  );
}
