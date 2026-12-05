import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { notifyDataChanged } from '../lib/dataMirror.js';
import { dirname, join, resolve, sep } from 'node:path';
import type { BranchFile } from '../types.js';

const MAX_FILE_BYTES = 500_000;
const BLOCKED_SEGMENTS = new Set(['.git', 'node_modules', '.env', '.ssh', '__pycache__']);
const SAFE_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._ -]*$/;

export function assertSafeRelativePath(input: string): string {
  const normalized = input.replace(/\\/g, '/').replace(/^\.\//, '').trim();
  if (!normalized || normalized.length > 180 || normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) {
    throw new Error(`Недопустимый путь файла: ${input}`);
  }
  const segments = normalized.split('/');
  if (segments.length > 6) throw new Error(`Слишком глубокая вложенность: ${input}`);
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..' || segment.endsWith('.')) {
      throw new Error(`Недопустимый сегмент пути: ${input}`);
    }
    if (BLOCKED_SEGMENTS.has(segment.toLowerCase())) throw new Error(`Запрещённая папка: ${segment}`);
    if (!SAFE_SEGMENT.test(segment)) throw new Error(`Недопустимые символы в пути: ${segment}`);
  }
  return segments.join('/');
}

export class WorkspaceManager {
  readonly root: string;

  constructor(dataDir: string) {
    this.root = join(dataDir, 'workspaces');
  }

  async init(): Promise<void> {
    await mkdir(this.root, { recursive: true });
  }

  branchDir(projectId: string, branchId: string): string {
    if (!/^[a-f0-9-]{20,}$/.test(projectId) || !/^[a-f0-9-]{20,}$/.test(branchId)) {
      throw new Error('Некорректный идентификатор ветки');
    }
    return join(this.root, projectId, branchId);
  }

  private safeJoin(base: string, relative: string): string {
    const safe = assertSafeRelativePath(relative);
    const target = resolve(base, safe);
    if (!target.startsWith(resolve(base) + sep)) throw new Error('Путь выходит за пределы ветки');
    return target;
  }

  async writeBundle(projectId: string, branchId: string, files: BranchFile[]): Promise<void> {
    const dir = this.branchDir(projectId, branchId);
    await rm(dir, { recursive: true, force: true });
    await mkdir(dir, { recursive: true });
    for (const file of files) {
      const target = this.safeJoin(dir, file.path);
      const bytes = Buffer.byteLength(file.content, 'utf8');
      if (bytes > MAX_FILE_BYTES) throw new Error(`Файл слишком большой: ${file.path}`);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.content, 'utf8'); notifyDataChanged();
    }
  }

  async writeFile(projectId: string, branchId: string, relativePath: string, content: string): Promise<void> {
    const dir = this.branchDir(projectId, branchId);
    const target = this.safeJoin(dir, relativePath);
    if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) throw new Error('Файл слишком большой');
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, content, 'utf8'); notifyDataChanged();
  }

  async readFile(projectId: string, branchId: string, relativePath: string): Promise<string> {
    const dir = this.branchDir(projectId, branchId);
    const target = this.safeJoin(dir, relativePath);
    const info = await stat(target);
    if (!info.isFile()) throw new Error('Это не файл');
    return readFile(target, 'utf8');
  }

  async fileExists(projectId: string, branchId: string, relativePath: string): Promise<boolean> {
    try {
      const info = await stat(this.safeJoin(this.branchDir(projectId, branchId), relativePath));
      return info.isFile();
    } catch {
      return false;
    }
  }

  async removeBranch(projectId: string, branchId: string): Promise<void> {
    await rm(this.branchDir(projectId, branchId), { recursive: true, force: true }); notifyDataChanged();
  }
}

export function makeBranchFile(path: string, content: string): BranchFile {
  const normalized = content.replace(/\r\n/g, '\n');
  return {
    path: assertSafeRelativePath(path),
    content: normalized,
    additions: normalized ? normalized.split('\n').length : 0,
    deletions: 0,
  };
}
