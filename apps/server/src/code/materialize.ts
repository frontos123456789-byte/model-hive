import type { BranchFile } from '../types.js';
import { makeBranchFile } from './workspace.js';
import { parseBundle, type GeneratedBundle, type ParseResult } from './parser.js';

export interface AgentDraft {
  text: string;
  files: Map<string, string>;
  touched: boolean;
}

function filesToBundle(files: Map<string, string>): GeneratedBundle {
  const list: BranchFile[] = [...files.entries()].map(([path, content]) => makeBranchFile(path, content));
  const hasServer = files.has('server.js');
  const entry = files.has('index.html') ? 'index.html' : hasServer ? 'server.js' : list[0]?.path ?? 'index.html';
  return {
    name: 'project',
    kind: hasServer && !files.has('index.html') ? 'node' : 'static',
    entry,
    notes: '',
    files: list,
  };
}

/** Prefer files the agent wrote. A JSON bundle in the final text still works for models that emit one. */
export function bundleFromAgent(generated: AgentDraft): ParseResult {
  if (generated.touched && generated.files.size > 0) {
    return { ok: true, bundle: filesToBundle(generated.files) };
  }
  const parsed = parseBundle(generated.text);
  if (parsed.ok) return parsed;
  if (generated.files.size > 0) return { ok: true, bundle: filesToBundle(generated.files) };
  return parsed;
}
