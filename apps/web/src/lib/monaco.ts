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

monaco.editor.defineTheme('modelhive-dark', {
  base: 'vs-dark',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '62705F', fontStyle: 'italic' },
    { token: 'keyword', foreground: 'C8FF4D' },
    { token: 'string', foreground: '8DE6B2' },
    { token: 'number', foreground: 'FFB86B' },
    { token: 'type', foreground: '72D6E4' },
    { token: 'tag', foreground: 'AFA2FF' },
    { token: 'attribute.name', foreground: 'C6E58B' },
    { token: 'delimiter', foreground: '7B897B' },
  ],
  colors: {
    'editor.background': '#0A0E0B',
    'editor.foreground': '#DDE7DA',
    'editorLineNumber.foreground': '#384439',
    'editorLineNumber.activeForeground': '#9FB69C',
    'editor.lineHighlightBackground': '#111811',
    'editor.lineHighlightBorder': '#00000000',
    'editor.selectionBackground': '#C8FF4D26',
    'editor.inactiveSelectionBackground': '#C8FF4D12',
    'editorCursor.foreground': '#C8FF4D',
    'editorIndentGuide.background1': '#1A241B',
    'editorIndentGuide.activeBackground1': '#334335',
    'editorWidget.background': '#0F1510',
    'editorWidget.border': '#263126',
    'editorSuggestWidget.background': '#0F1510',
    'editorSuggestWidget.selectedBackground': '#1B261C',
    'editorHoverWidget.background': '#0F1510',
    'editorHoverWidget.border': '#2A372B',
    'minimap.background': '#0A0E0B',
    'scrollbarSlider.background': '#2A372B99',
    'scrollbarSlider.hoverBackground': '#3A4B3C99',
    'editorOverviewRuler.border': '#00000000',
  },
});

monaco.editor.defineTheme('modelhive-light', {
  base: 'vs',
  inherit: true,
  rules: [
    { token: 'comment', foreground: '7E8A76', fontStyle: 'italic' },
    { token: 'keyword', foreground: '53700B' },
    { token: 'string', foreground: '0B7A4D' },
    { token: 'number', foreground: 'B45309' },
    { token: 'type', foreground: '0E7490' },
    { token: 'tag', foreground: '6D28D9' },
    { token: 'attribute.name', foreground: '4D7C0F' },
  ],
  colors: {
    'editor.background': '#F7F8F2',
    'editor.foreground': '#20251E',
    'editorLineNumber.foreground': '#A0A99B',
    'editorLineNumber.activeForeground': '#4E5A48',
    'editor.lineHighlightBackground': '#EDF0E7',
    'editorCursor.foreground': '#53700B',
    'editor.selectionBackground': '#BDE05D55',
    'editorWidget.background': '#FFFFFF',
    'editorWidget.border': '#DCE2D3',
    'editorSuggestWidget.background': '#FFFFFF',
    'editorSuggestWidget.selectedBackground': '#F0F4E8',
    'scrollbarSlider.background': '#C7D0BEB3',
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
