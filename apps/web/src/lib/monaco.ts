import * as monaco from 'monaco-editor';
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker';
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker';
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker';
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker';
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker';
import { loader } from '@monaco-editor/react';

(self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    if (label === 'json') return new jsonWorker();
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker();
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker();
    if (label === 'typescript' || label === 'javascript') return new tsWorker();
    return new editorWorker();
  },
};

loader.config({ monaco });

// Editor themes follow the "paper & ink" palette: warm neutrals, one terracotta accent.
monaco.editor.defineTheme('modelhive-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '7A7062', fontStyle: 'italic' },
    { token: 'keyword', foreground: 'E2724A' },
    { token: 'string', foreground: 'A9C69B' },
    { token: 'number', foreground: 'E5B25D' },
    { token: 'type', foreground: '8FBCC6' },
    { token: 'tag', foreground: 'D9A07F' },
    { token: 'attribute.name', foreground: 'C9B98F' },
    { token: 'delimiter', foreground: '8A8172' },
  ],
  colors: {
    'editor.background': '#171511',
    'editor.foreground': '#E8E0D2',
    'editorLineNumber.foreground': '#4A443A',
    'editorLineNumber.activeForeground': '#B2A794',
    'editor.lineHighlightBackground': '#1E1B16',
    'editor.lineHighlightBorder': '#00000000',
    'editor.selectionBackground': '#E2724A33',
    'editor.inactiveSelectionBackground': '#E2724A18',
    'editorCursor.foreground': '#E2724A',
    'editorIndentGuide.background1': '#26221C',
    'editorIndentGuide.activeBackground1': '#3B362D',
    'editorWidget.background': '#1D1A16',
    'editorWidget.border': '#3B362D',
    'editorSuggestWidget.background': '#1D1A16',
    'editorSuggestWidget.selectedBackground': '#2A2620',
    'editorHoverWidget.background': '#1D1A16',
    'editorHoverWidget.border': '#3B362D',
    'minimap.background': '#171511',
    'scrollbarSlider.background': '#3B362D99',
    'scrollbarSlider.hoverBackground': '#4C463B99',
    'editorOverviewRuler.border': '#00000000',
  },
});

monaco.editor.defineTheme('modelhive-light', {
  base: 'vs',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '9A8F80', fontStyle: 'italic' },
    { token: 'keyword', foreground: 'B0401F' },
    { token: 'string', foreground: '3F6F3C' },
    { token: 'number', foreground: '9A5F0C' },
    { token: 'type', foreground: '2F6F7D' },
    { token: 'tag', foreground: '8A3A1E' },
    { token: 'attribute.name', foreground: '6E5A2E' },
    { token: 'delimiter', foreground: '8F8576' },
  ],
  colors: {
    'editor.background': '#F7F2E9',
    'editor.foreground': '#1C1915',
    'editorLineNumber.foreground': '#B9AE9D',
    'editorLineNumber.activeForeground': '#5E5548',
    'editor.lineHighlightBackground': '#EFE8DC',
    'editor.lineHighlightBorder': '#00000000',
    'editorCursor.foreground': '#C0482A',
    'editor.selectionBackground': '#C0482A26',
    'editorWidget.background': '#FBF8F2',
    'editorWidget.border': '#E2D9CA',
    'editorSuggestWidget.background': '#FBF8F2',
    'editorSuggestWidget.selectedBackground': '#F1EBE0',
    'scrollbarSlider.background': '#CFC4B1B3',
    'editorOverviewRuler.border': '#00000000',
  },
});
export { monaco };

export function languageFor(path: string): string {
  const extension = path.split('.').pop()?.toLowerCase();
  switch (extension) {
    case 'js':
    case 'mjs':
    case 'cjs':
    case 'jsx':
      return 'javascript';
    case 'ts':
    case 'tsx':
      return 'typescript';
    case 'html':
    case 'htm':
      return 'html';
    case 'css':
      return 'css';
    case 'json':
      return 'json';
    case 'md':
      return 'markdown';
    case 'svg':
      return 'xml';
    case 'py':
      return 'python';
    case 'sh':
      return 'shell';
    default:
      return 'plaintext';
  }
}
