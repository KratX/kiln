'use client';

import { useEffect, useState } from 'react';
import { Flame, Play, Rocket, Save, Terminal, Trash2 } from 'lucide-react';
import type { Language, RunResult } from '@kiln/shared';
import { CodeEditor } from '@/components/CodeEditor';
import { DevNoticeModal } from '@/components/DevNoticeModal';
import { PreviewFrame } from '@/components/PreviewFrame';
import { TelemetryBar } from '@/components/TelemetryBar';
import { TerminalConsole } from '@/components/TerminalConsole';
import {
  createDeployment,
  deleteDeployment,
  deleteSnippet,
  listDeployments,
  listSnippets,
  runOnServer,
  saveSnippet,
  subscribeDeployEvents,
  type DeploymentSummary,
  type SnippetItem,
} from '@/lib/api';
import { STARTER_CODE, canRunInBrowser, runInBrowserWorker } from '@/runners/wasm-runner';

type WorkspaceMode = 'runner' | 'preview';

export default function KilnWorkspacePage() {
  const [mode, setMode] = useState<WorkspaceMode>('runner');

  // Mode A state
  const [language, setLanguage] = useState<Language>('javascript');
  const [code, setCode] = useState<string>(STARTER_CODE.javascript);
  const [stdin, setStdin] = useState<string>('');
  const [preferBackend, setPreferBackend] = useState<'auto' | 'wasm' | 'server'>('auto');
  const [running, setRunning] = useState(false);
  const [runResult, setRunResult] = useState<RunResult | null>(null);
  const [runnerError, setRunnerError] = useState('');
  const [snippets, setSnippets] = useState<SnippetItem[]>([]);

  // Mode B state
  const [repoUrl, setRepoUrl] = useState('https://github.com/vercel/next.js');
  const [branch, setBranch] = useState('main');
  const [slug, setSlug] = useState('');
  const [deployMode, setDeployMode] = useState<'auto' | 'static' | 'container'>('auto');
  const [deployLogs, setDeployLogs] = useState('');
  const [deploying, setDeploying] = useState(false);
  const [activePreviewUrl, setActivePreviewUrl] = useState<string | null>(null);
  const [activeHostType, setActiveHostType] = useState<'static' | 'container' | undefined>();
  const [deployments, setDeployments] = useState<DeploymentSummary[]>([]);

  useEffect(() => {
    void listSnippets().then(setSnippets);
    void listDeployments().then(setDeployments);
  }, []);

  const handleLanguageChange = (next: Language) => {
    setLanguage(next);
    setCode(STARTER_CODE[next]);
    setRunResult(null);
    setRunnerError('');
  };

  const handleRun = async () => {
    setRunning(true);
    setRunnerError('');
    setRunResult(null);
    try {
      const useBrowser =
        preferBackend === 'wasm' || (preferBackend === 'auto' && canRunInBrowser(language));
      const res = useBrowser
        ? await runInBrowserWorker({ language, code, stdin: stdin || undefined, preferBackend: 'wasm' })
        : await runOnServer({ language, code, stdin: stdin || undefined, preferBackend: 'server' });
      setRunResult(res);
    } catch (err) {
      setRunnerError(err instanceof Error ? err.message : String(err));
    } finally {
      setRunning(false);
    }
  };

  const handleSaveSnippet = async () => {
    const title = window.prompt('Snippet title:', `${language} snippet`);
    if (!title) return;
    try {
      await saveSnippet({ title, language, code });
      setSnippets(await listSnippets());
    } catch (err) {
      setRunnerError(err instanceof Error ? err.message : 'Failed to save snippet');
    }
  };

  const handleDeploy = async () => {
    setDeploying(true);
    setDeployLogs('');
    try {
      const res = await createDeployment({
        repoUrl,
        branch,
        slug: slug.trim() || undefined,
        mode: deployMode,
      });
      setDeployLogs(
        `Queued deployment ${res.deployId}\nSlug: ${res.slug}\nCommit: ${res.commitSha.slice(0, 12)}\n`,
      );
      if (res.cacheHit && res.previewUrl) {
        setActivePreviewUrl(res.previewUrl);
        setActiveHostType(res.hostType);
        setDeployLogs((prev) => prev + `Cache hit! Reusing ${res.previewUrl}\n`);
      } else {
        const unsubscribe = subscribeDeployEvents(res.deployId, res.streamToken, (ev) => {
          if (ev.type === 'status') {
            setDeployLogs((prev) => prev + `[${ev.status}] ${ev.message ?? ''}\n`);
          } else if (ev.type === 'log') {
            setDeployLogs((prev) => prev + ev.chunk);
          } else if (ev.type === 'ready') {
            setActivePreviewUrl(ev.previewUrl);
            setActiveHostType(ev.hostType);
            setDeployLogs((prev) => prev + `\nReady: ${ev.previewUrl}\n`);
            void listDeployments().then(setDeployments);
          } else if (ev.type === 'error') {
            setDeployLogs((prev) => prev + `\nERROR [${ev.code}]: ${ev.message}\n`);
          } else if (ev.type === 'closed') {
            setDeployLogs((prev) => prev + `\nClosed (${ev.reason})\n`);
            unsubscribe();
          }
        });
      }
      setDeployments(await listDeployments());
    } catch (err) {
      setDeployLogs(`ERROR: ${err instanceof Error ? err.message : String(err)}\n`);
    } finally {
      setDeploying(false);
    }
  };

  return (
    <div className="flex h-screen flex-col">
      <DevNoticeModal />
      {/* Header */}
      <header className="flex items-center justify-between border-b border-zinc-800 bg-[#0f1217] px-4 py-2.5">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-2 font-semibold tracking-tight text-zinc-100">
            <Flame className="h-5 w-5 text-amber-400" />
            <span>Kiln</span>
          </div>
          <span className="hidden rounded border border-zinc-800 bg-zinc-900 px-2 py-0.5 text-[11px] text-zinc-400 sm:inline">
            v2.1 · gVisor + Railpack
          </span>
        </div>

        <nav className="flex items-center gap-1 rounded-lg border border-zinc-800 bg-zinc-900/70 p-0.5 text-xs">
          <button
            type="button"
            onClick={() => setMode('runner')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition ${
              mode === 'runner' ? 'bg-amber-500/15 text-amber-300' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Terminal className="h-3.5 w-3.5" />
            Instant Runner
          </button>
          <button
            type="button"
            onClick={() => setMode('preview')}
            className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1 font-medium transition ${
              mode === 'preview' ? 'bg-amber-500/15 text-amber-300' : 'text-zinc-400 hover:text-zinc-200'
            }`}
          >
            <Rocket className="h-3.5 w-3.5" />
            Repo Previews
          </button>
        </nav>
      </header>

      {/* Main Content */}
      {mode === 'runner' ? (
        <main className="flex min-h-0 flex-1 flex-col gap-3 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <select
                value={language}
                onChange={(e) => handleLanguageChange(e.target.value as Language)}
                className="rounded-md border border-zinc-800 bg-[#111318] px-2.5 py-1.5 text-zinc-200"
              >
                <option value="javascript">JavaScript (Browser Worker / gVisor)</option>
                <option value="python">Python 3.12 (Browser WASM / gVisor)</option>
                <option value="typescript">TypeScript (Server gVisor)</option>
                <option value="go">Go 1.24 (Server gVisor)</option>
                <option value="cpp">C++20 (Server gVisor)</option>
              </select>
              <select
                value={preferBackend}
                onChange={(e) => setPreferBackend(e.target.value as 'auto' | 'wasm' | 'server')}
                className="rounded-md border border-zinc-800 bg-[#111318] px-2.5 py-1.5 text-zinc-300"
              >
                <option value="auto">Auto (Browser / gVisor)</option>
                <option value="wasm">Browser Worker Only</option>
                <option value="server">Server Sandbox (gVisor)</option>
              </select>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleSaveSnippet()}
                className="inline-flex items-center gap-1.5 rounded-md border border-zinc-800 bg-[#111318] px-3 py-1.5 text-xs text-zinc-300 hover:bg-zinc-800"
              >
                <Save className="h-3.5 w-3.5" />
                Save
              </button>
              <button
                type="button"
                disabled={running}
                onClick={() => void handleRun()}
                className="inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-50"
              >
                <Play className="h-3.5 w-3.5" />
                {running ? 'Running...' : 'Run'}
              </button>
            </div>
          </div>

          <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-12">
            <div className="flex min-h-[300px] flex-col gap-2 lg:col-span-7">
              <div className="min-h-0 flex-1">
                <CodeEditor
                  language={language}
                  value={code}
                  onChange={setCode}
                  onRunShortcut={() => void handleRun()}
                />
              </div>
              <input
                value={stdin}
                onChange={(e) => setStdin(e.target.value)}
                placeholder="Optional stdin..."
                className="rounded-md border border-zinc-800 bg-[#111318] px-3 py-1.5 font-mono text-xs text-zinc-200 placeholder:text-zinc-600"
              />
            </div>

            <div className="flex min-h-[260px] flex-col gap-2 lg:col-span-5">
              <div className="min-h-0 flex-1">
                <TerminalConsole
                  stdout={runResult?.stdout ?? ''}
                  stderr={runnerError ? `${runnerError}\n` : (runResult?.stderr ?? '')}
                  onClear={() => {
                    setRunResult(null);
                    setRunnerError('');
                  }}
                />
              </div>
              {snippets.length > 0 && (
                <div className="max-h-36 overflow-auto rounded-lg border border-zinc-800 bg-[#111318] p-2">
                  <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-zinc-500">
                    Saved Snippets
                  </div>
                  <div className="flex flex-col gap-1">
                    {snippets.map((s) => (
                      <div
                        key={s.id}
                        className="flex items-center justify-between rounded px-2 py-1 text-xs hover:bg-zinc-800/70"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setLanguage(s.language as Language);
                            setCode(s.code);
                          }}
                          className="truncate text-left text-zinc-200"
                        >
                          {s.title} <span className="text-zinc-500">({s.language})</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteSnippet(s.id).then(() => listSnippets().then(setSnippets))}
                          className="text-zinc-500 hover:text-rose-400"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          <TelemetryBar result={runResult} running={running} />
        </main>
      ) : (
        <main className="flex min-h-0 flex-1 flex-col gap-3 p-3">
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-zinc-800 bg-[#111318] p-2.5 text-xs">
            <input
              value={repoUrl}
              onChange={(e) => setRepoUrl(e.target.value)}
              placeholder="https://github.com/owner/repo"
              className="min-w-[240px] flex-1 rounded-md border border-zinc-800 bg-[#0d1015] px-3 py-1.5 font-mono text-zinc-200"
            />
            <input
              value={branch}
              onChange={(e) => setBranch(e.target.value)}
              placeholder="branch"
              className="w-28 rounded-md border border-zinc-800 bg-[#0d1015] px-2.5 py-1.5 font-mono text-zinc-200"
            />
            <input
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="optional-slug"
              className="w-36 rounded-md border border-zinc-800 bg-[#0d1015] px-2.5 py-1.5 font-mono text-zinc-200"
            />
            <select
              value={deployMode}
              onChange={(e) => setDeployMode(e.target.value as 'auto' | 'static' | 'container')}
              className="rounded-md border border-zinc-800 bg-[#0d1015] px-2.5 py-1.5 text-zinc-300"
            >
              <option value="auto">Auto (Static / gVisor)</option>
              <option value="static">Static (Pages)</option>
              <option value="container">Container (gVisor)</option>
            </select>
            <button
              type="button"
              disabled={deploying}
              onClick={() => void handleDeploy()}
              className="inline-flex items-center gap-1.5 rounded-md bg-amber-500 px-3.5 py-1.5 font-semibold text-zinc-950 hover:bg-amber-400 disabled:opacity-50"
            >
              <Rocket className="h-3.5 w-3.5" />
              {deploying ? 'Deploying...' : 'Deploy Preview'}
            </button>
          </div>

          <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-12">
            <div className="flex min-h-[260px] flex-col gap-2 lg:col-span-5">
              <div className="min-h-0 flex-1">
                <TerminalConsole
                  title="Build & Deploy Stream (SSE)"
                  stdout={deployLogs}
                  stderr=""
                  onClear={() => setDeployLogs('')}
                />
              </div>
              {deployments.length > 0 && (
                <div className="max-h-44 overflow-auto rounded-lg border border-zinc-800 bg-[#111318] p-2">
                  <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-zinc-500">
                    Recent Deployments
                  </div>
                  <div className="flex flex-col gap-1">
                    {deployments.map((d) => (
                      <div
                        key={d.id}
                        className="flex items-center justify-between gap-2 rounded px-2 py-1 text-xs hover:bg-zinc-800/70"
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (d.previewUrl) {
                              setActivePreviewUrl(d.previewUrl);
                              setActiveHostType(d.hostType);
                            }
                          }}
                          className="truncate text-left text-zinc-200"
                        >
                          {d.slug} <span className="text-zinc-500">· {d.status}</span>
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            void deleteDeployment(d.id).then(() =>
                              listDeployments().then(setDeployments),
                            )
                          }
                          className="text-zinc-500 hover:text-rose-400"
                        >
                          <Trash2 className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
            <div className="min-h-[300px] lg:col-span-7">
              <PreviewFrame previewUrl={activePreviewUrl} hostType={activeHostType} />
            </div>
          </div>
        </main>
      )}
    </div>
  );
}
