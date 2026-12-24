'use client';

import Editor from '@monaco-editor/react';
import type { Language } from '@kiln/shared';

const MONACO_LANG_MAP: Record<Language, string> = {
  python: 'python',
  javascript: 'javascript',
  typescript: 'typescript',
  go: 'go',
  cpp: 'cpp',
};

interface CodeEditorProps {
  language: Language;
  value: string;
  onChange: (value: string) => void;
  onRunShortcut: () => void;
}

export function CodeEditor({ language, value, onChange, onRunShortcut }: CodeEditorProps) {
  return (
    <div className="h-full w-full overflow-hidden rounded-lg border border-zinc-800 bg-[#111318]">
      <Editor
        height="100%"
        theme="vs-dark"
        language={MONACO_LANG_MAP[language]}
        value={value}
        onChange={(next) => onChange(next ?? '')}
        onMount={(editor, monaco) => {
          editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, onRunShortcut);
        }}
        options={{
          minimap: { enabled: false },
          fontSize: 13.5,
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
          lineNumbersMinChars: 3,
          padding: { top: 12, bottom: 12 },
          scrollBeyondLastLine: false,
          automaticLayout: true,
          tabSize: language === 'python' ? 4 : 2,
        }}
      />
    </div>
  );
}
