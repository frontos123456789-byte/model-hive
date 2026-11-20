import type { BranchFile } from '../types.js';
import { makeBranchFile } from './workspace.js';

export interface GeneratedBundle {
  name: string;
  kind: 'static' | 'node';
  entry: string;
  files: BranchFile[];
  notes: string;
}

export type ParseResult = { ok: true; bundle: GeneratedBundle } | { ok: false; error: string; rawExcerpt: string };

export interface TrackerSnapshot {
  file: string | null;
  line: number;
  tokens: number;
  inContent: boolean;
}

function escapeControlCharsInStrings(raw: string): string {
  let output = '';
  let inString = false;
  let escaped = false;
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index]!;
    if (inString) {
      if (escaped) {
        escaped = false;
        output += char;
        continue;
      }
      if (char === '\\') {
        escaped = true;
        output += char;
        continue;
      }
      if (char === '"') {
        inString = false;
        output += char;
        continue;
      }
      const code = char.charCodeAt(0);
      if (code < 0x20) {
        if (char === '\n') output += '\\n';
        else if (char === '\r') output += '\\r';
        else if (char === '\t') output += '\\t';
        else output += `\\u${code.toString(16).padStart(4, '0')}`;
        continue;
      }
      output += char;
    } else {
      if (char === '"') inString = true;
      output += char;
    }
  }
  return output;
}

function extractBalanced(text: string, start: number): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(start, index + 1);
    }
  }
  return null;
}

function tryParseObject(raw: string): unknown | null {
  const candidates = [raw];
  const sanitized = escapeControlCharsInStrings(raw);
  if (sanitized !== raw) candidates.push(sanitized);
  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      // Try the next form.
    }
  }
  return null;
}

function findJsonObjects(text: string): string[] {
  const found: string[] = [];
  let cursor = text.indexOf('{');
  let guard = 0;
  while (cursor !== -1 && guard < 12) {
    guard += 1;
    const candidate = extractBalanced(text, cursor);
    if (candidate) {
      found.push(candidate);
      cursor = text.indexOf('{', cursor + candidate.length);
    } else {
      cursor = text.indexOf('{', cursor + 1);
    }
  }
  return found;
}

function fencedBlocks(text: string): Array<{ language: string; content: string }> {
  const blocks: Array<{ language: string; content: string }> = [];
  const regex = /```([a-zA-Z0-9_-]*)\s*\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    blocks.push({ language: (match[1] ?? '').toLowerCase(), content: match[2]?.trim() ?? '' });
  }
  return blocks;
}

interface RawBundle {
  name?: unknown;
  kind?: unknown;
  entry?: unknown;
  files?: unknown;
  notes?: unknown;
}

function normalizeKind(value: unknown, files: Array<{ path: string; content: string }>): 'static' | 'node' {
  if (value === 'node' || value === 'server' || value === 'backend') return 'node';
  if (value === 'static' || value === 'web' || value === 'frontend') return 'static';
  return files.some((file) => file.path === 'package.json' || /(^|\/)(server|backend)\.(js|mjs|ts)$/.test(file.path))
    ? 'node'
    : 'static';
}

function pickEntry(kind: 'static' | 'node', requested: unknown, files: BranchFile[]): string | null {
  const paths = files.map((file) => file.path);
  if (typeof requested === 'string') {
    const clean = requested.replace(/^\.\//, '').replace(/^\//, '');
    if (paths.includes(clean)) return clean;
  }
  if (kind === 'static') {
    if (paths.includes('index.html')) return 'index.html';
    return paths.find((path) => path.endsWith('.html')) ?? null;
  }
  return (
    paths.find((path) => path === 'server.js') ??
    paths.find((path) => path === 'index.js') ??
    paths.find((path) => /(^|\/)(server|app|main)\.(mjs|js|ts)$/.test(path)) ??
    null
  );
}

function cleanName(value: unknown, files: BranchFile[]): string {
  if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 100);
  const html = files.find((file) => file.path.endsWith('.html'))?.content;
  const title = html?.match(/<title>([^<]+)<\/title>/i)?.[1]?.trim();
  return title?.slice(0, 100) || 'Новый проект';
}

function buildBundle(raw: RawBundle): ParseResult {
  let entries: Array<{ path: string; content: string }>;
  if (Array.isArray(raw.files)) {
    entries = raw.files
      .filter((item): item is { path: string; content: string } => {
        return Boolean(item && typeof item === 'object' && 'path' in item && typeof (item as { path: unknown }).path === 'string');
      })
      .map((item) => ({
        path: String(item.path),
        content: typeof item.content === 'string' ? item.content : '',
      }));
  } else if (raw.files && typeof raw.files === 'object') {
    entries = Object.entries(raw.files as Record<string, unknown>)
      .filter(([, value]) => typeof value === 'string')
      .map(([path, content]) => ({ path, content: content as string }));
  } else {
    return { ok: false, error: 'В JSON нет массива files', rawExcerpt: JSON.stringify(raw).slice(0, 500) };
  }

  if (entries.length === 0) return { ok: false, error: 'Модель не вернула ни одного файла', rawExcerpt: '' };
  if (entries.length > 30) return { ok: false, error: 'Слишком много файлов (максимум 30)', rawExcerpt: '' };

  const files: BranchFile[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (const entry of entries) {
    const cleanPath = entry.path.replace(/^\/+/, '').replace(/^\.\//, '');
    if (seen.has(cleanPath)) continue;
    total += entry.content.length;
    if (total > 1_200_000) return { ok: false, error: 'Слишком большой суммарный размер проекта', rawExcerpt: '' };
    try {
      files.push(makeBranchFile(cleanPath, entry.content));
      seen.add(cleanPath);
    } catch (error) {
      return {
        ok: false,
        error: `Недопустимый файл: ${error instanceof Error ? error.message : cleanPath}`,
        rawExcerpt: '',
      };
    }
  }

  const kind = normalizeKind(raw.kind, files);
  const entry = pickEntry(kind, raw.entry, files);
  if (!entry) {
    return {
      ok: false,
      error: kind === 'static' ? 'Нет HTML-точки входа' : 'Нет серверной JS-точки входа',
      rawExcerpt: '',
    };
  }

  return {
    ok: true,
    bundle: {
      name: cleanName(raw.name, files),
      kind,
      entry,
      files,
      notes: typeof raw.notes === 'string' ? raw.notes.slice(0, 2_000) : '',
    },
  };
}

function parseMarkdownFallback(text: string): ParseResult {
  const blocks = fencedBlocks(text);
  const html = blocks.find((block) => ['html', 'htm'].includes(block.language))?.content;
  const css = blocks.find((block) => block.language === 'css')?.content;
  const js = blocks.find((block) => ['js', 'javascript'].includes(block.language))?.content;
  if (!html) {
    if (/<!doctype html>/i.test(text)) {
      return buildBundle({ name: 'Generated page', kind: 'static', entry: 'index.html', files: [{ path: 'index.html', content: text }] });
    }
    return { ok: false, error: 'Ответ модели не является JSON-бандлом и не содержит HTML', rawExcerpt: text.slice(0, 500) };
  }
  const rawFiles: Array<{ path: string; content: string }> = [{ path: 'index.html', content: html }];
  if (css) rawFiles.push({ path: 'styles.css', content: css });
  if (js) rawFiles.push({ path: 'app.js', content: js });
  return buildBundle({ name: 'Generated page', kind: 'static', entry: 'index.html', files: rawFiles });
}

export function parseBundle(text: string): ParseResult {
  const trimmed = text.trim().replace(/^\uFEFF/, '');
  if (!trimmed) return { ok: false, error: 'Пустой ответ модели', rawExcerpt: '' };

  const direct = tryParseObject(trimmed);
  if (direct && typeof direct === 'object') {
    const result = buildBundle(direct as RawBundle);
    if (result.ok) return result;
  }

  for (const block of fencedBlocks(trimmed)) {
    if (!block.content.startsWith('{')) continue;
    const parsed = tryParseObject(block.content);
    if (parsed && typeof parsed === 'object') {
      const result = buildBundle(parsed as RawBundle);
      if (result.ok) return result;
    }
  }

  for (const object of findJsonObjects(trimmed)) {
    const parsed = tryParseObject(object);
    if (parsed && typeof parsed === 'object') {
      const result = buildBundle(parsed as RawBundle);
      if (result.ok) return result;
      if (result.error.includes('files')) continue;
    }
  }

  const fallback = parseMarkdownFallback(trimmed);
  if (fallback.ok) return fallback;
  return {
    ok: false,
    error: fallback.error,
    rawExcerpt: trimmed.slice(0, 800),
  };
}

export function extractJsonValue(text: string): unknown | null {
  const trimmed = text.trim();
  const direct = tryParseObject(trimmed);
  if (direct !== null) return direct;
  for (const block of fencedBlocks(trimmed)) {
    const parsed = tryParseObject(block.content);
    if (parsed !== null) return parsed;
  }
  for (const object of findJsonObjects(trimmed)) {
    const parsed = tryParseObject(object);
    if (parsed !== null) return parsed;
  }
  return null;
}

export interface LiveFile {
  path: string;
  content: string;
  complete: boolean;
}

/**
 * Decodes a JSON string body starting at `start` (just after the opening
 * quote). Stops at the closing quote or at the end of the buffer; a trailing
 * incomplete escape sequence is left out so partial output is always valid.
 */
function decodePartialJsonString(raw: string, start: number): { text: string; complete: boolean } {
  let text = '';
  let index = start;
  while (index < raw.length) {
    const char = raw[index]!;
    if (char === '"') return { text, complete: true };
    if (char !== '\\') {
      text += char;
      index += 1;
      continue;
    }
    const next = raw[index + 1];
    if (next === undefined) break;
    if (next === 'u') {
      const hex = raw.slice(index + 2, index + 6);
      if (hex.length < 4) break;
      const code = Number.parseInt(hex, 16);
      if (Number.isFinite(code)) text += String.fromCharCode(code);
      index += 6;
      continue;
    }
    const map: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '"': '"', '\\': '\\', '/': '/' };
    text += map[next] ?? next;
    index += 2;
  }
  return { text, complete: false };
}

/**
 * Extracts every file the model has started writing from a partial JSON
 * bundle stream, in order, with the content decoded so far.
 */
export function extractLiveFiles(raw: string): LiveFile[] {
  const files: LiveFile[] = [];
  const pattern = /"path"\s*:\s*"((?:\\.|[^"\\])*)"\s*,\s*"content"\s*:\s*"/g;
  for (const match of raw.matchAll(pattern)) {
    if (match.index === undefined) continue;
    const path = decodePartialJsonString(`${match[1]}"`, 0).text;
    const decoded = decodePartialJsonString(raw, match.index + match[0].length);
    const existing = files.findIndex((file) => file.path === path);
    const entry = { path, content: decoded.text, complete: decoded.complete };
    if (existing >= 0) files[existing] = entry;
    else files.push(entry);
  }
  return files;
}

export class BundleStreamTracker {
  private raw = '';

  liveFiles(): LiveFile[] {
    return extractLiveFiles(this.raw);
  }

  reset(): void {
    this.raw = '';
  }

  append(chunk: string): TrackerSnapshot {
    this.raw += chunk;
    return this.snapshot();
  }

  get text(): string {
    return this.raw;
  }

  snapshot(): TrackerSnapshot {
    const tail = this.raw.slice(-120_000);
    const pathMatches = [...tail.matchAll(/"path"\s*:\s*"((?:\\.|[^"\\])*)"/g)];
    const file = pathMatches.at(-1)?.[1]?.replace(/\\"/g, '"') ?? null;
    const contentMatches = [...tail.matchAll(/"content"\s*:\s*"/g)];
    const lastContent = contentMatches.at(-1);
    let line = 1;
    let inContent = false;
    if (lastContent?.index !== undefined) {
      const start = lastContent.index + lastContent[0].length;
      const after = tail.slice(start);
      inContent = true;
      // Count JSON-escaped newlines written so far in this string.
      line += (after.match(/\\n/g) ?? []).length;
    }
    return {
      file,
      line,
      tokens: Math.ceil(this.raw.length / 4),
      inContent,
    };
  }
}
