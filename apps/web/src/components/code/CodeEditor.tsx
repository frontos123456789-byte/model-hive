import { useEffect, useRef, useState } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import type { editor as MonacoEditor } from 'monaco-editor';
import { useApp } from '../../state/AppContext';
import { languageFor, monaco } from '../../lib/monaco';

export interface WriterCursor {
  id: string;
  label: string;
  color: string;
  file: string | null;
  line: number | null;
  status: string;
}

function safeColor(color: string): string {
  return /^#[0-9a-fA-F]{6}$/.test(color) ? color : '#c0482a';
}

export function CodeEditor({
  path,
  value,
  onChange,
  writers,
  readOnly = false,
  followLine = null,
}: {
  path: string | null;
  value: string;
  onChange: (value: string) => void;
  writers: WriterCursor[];
  readOnly?: boolean;
  followLine?: number | null;
}) {
  const { resolvedTheme } = useApp();
  const editorRef = useRef<MonacoEditor.IStandaloneCodeEditor | null>(null);
  const decorationRef = useRef<string[]>([]);
  const [mounted, setMounted] = useState(false);

  const onMount: OnMount = (editor) => {
    editorRef.current = editor;
    setMounted(true);
    if (!readOnly) editor.focus();
  };

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    // Editor paths are "<branchId>/<file>"; a writer belongs to exactly one branch.
    const next = writers
      .filter((writer) => `${writer.id}/${writer.file}` === path && writer.line && writer.line > 0)
      .map((writer) => {
        const id = writer.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 24);
        const line = Math.max(1, writer.line ?? 1);
        return {
          range: new monaco.Range(line, 1, line, 1),
          options: {
            isWholeLine: true,
            className: `mh-remote-line-${id}`,
            linesDecorationsClassName: `mh-remote-margin-${id}`,
            overviewRuler: {
              color: safeColor(writer.color),
              position: monaco.editor.OverviewRulerLane.Left,
            },
            hoverMessage: { value: `${writer.label} · ${writer.file}:${line}` },
          },
        };
      });
    decorationRef.current = editor.deltaDecorations(decorationRef.current, next);
  }, [path, writers, mounted, value]);

  // While a model streams into this file, keep its current line in view.
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor || !followLine) return;
    editor.revealLineInCenterIfOutsideViewport(followLine, 0);
  }, [followLine, value, mounted]);

  return (
    <div className="code-editor">
      <style>
        {writers
          .map((writer) => {
            const id = writer.id.replace(/[^a-zA-Z0-9]/g, '').slice(0, 24);
            const color = safeColor(writer.color);
            return `.mh-remote-line-${id}{background:${color}10;border-top:1px solid ${color}1f;border-bottom:1px solid ${color}1f}.mh-remote-margin-${id}{border-left:3px solid ${color};margin-left:3px;box-shadow:0 0 12px ${color}66}`;
          })
          .join('\n')}
      </style>
      {path ? (
        <Editor
          path={path}
          language={languageFor(path)}
          value={value}
          theme={resolvedTheme === 'light' ? 'modelhive-light' : 'modelhive-dark'}
          onMount={onMount}
          onChange={(next) => onChange(next ?? '')}
          loading={<div className="editor-loading"><span className="spinner" /> Monaco</div>}
          options={{
            readOnly,
            fontSize: 13.5,
            lineHeight: 22,
            fontFamily: '"JetBrains Mono Variable", "JetBrains Mono", Consolas, monospace',
            fontLigatures: true,
            minimap: { enabled: false },
            padding: { top: 18, bottom: 24 },
            scrollBeyondLastLine: false,
            smoothScrolling: true,
            cursorBlinking: 'smooth',
            renderLineHighlight: 'all',
            lineNumbersMinChars: 3,
            glyphMargin: false,
            folding: true,
            automaticLayout: true,
            tabSize: 2,
            wordWrap: 'off',
            guides: { indentation: true, bracketPairs: true },
            bracketPairColorization: { enabled: true },
            overviewRulerBorder: false,
            hideCursorInOverviewRuler: true,
            scrollbar: { verticalScrollbarSize: 10, horizontalScrollbarSize: 10, useShadows: false },
          }}
        />
      ) : (
        <div className="editor-placeholder">
          <span className="terminal-line"><i /> выбор файла</span>
          <p>Файлы появятся, когда ветка завершит генерацию.</p>
        </div>
      )}
    </div>
  );
}
