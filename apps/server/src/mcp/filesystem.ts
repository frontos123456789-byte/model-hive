import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';

const MAX_READ = 100_000;

function safePath(root: string, relative: string): string {
  const normalized = relative.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized || normalized.startsWith('/') || normalized.split('/').includes('..')) {
    throw new Error('Недопустимый путь');
  }
  const target = resolve(root, normalized);
  if (!target.startsWith(resolve(root) + sep)) throw new Error('Путь выходит за пределы коннектора');
  return target;
}

export class FilesystemConnector {
  private readonly baseDir: string;

  constructor(dataDir: string) {
    this.baseDir = join(dataDir, 'mcp', 'filesystem');
  }

  rootFor(userId: string): string {
    return join(this.baseDir, userId);
  }

  async connect(userId: string): Promise<void> {
    const root = this.rootFor(userId);
    await mkdir(root, { recursive: true });
    const readme = join(root, 'README.md');
    try {
      await stat(readme);
    } catch {
      await writeFile(
        readme,
        '# ModelHive filesystem connector\n\nThis folder is a read-only scope exposed to MCP tools. Add text files here to test `list_files` and `read_file`.\n',
        'utf8',
      );
    }
  }

  async listFiles(userId: string): Promise<Array<{ path: string; size: number; type: 'file' | 'dir' }>> {
    const root = this.rootFor(userId);
    await this.connect(userId);
    const output: Array<{ path: string; size: number; type: 'file' | 'dir' }> = [];
    const walk = async (dir: string, prefix: string, depth: number): Promise<void> => {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries.slice(0, 100)) {
        if (entry.name.startsWith('.')) continue;
        const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) {
          output.push({ path: relative, size: 0, type: 'dir' });
          if (depth < 2) await walk(join(dir, entry.name), relative, depth + 1);
        } else {
          const info = await stat(join(dir, entry.name));
          output.push({ path: relative, size: info.size, type: 'file' });
        }
      }
    };
    await walk(root, '', 0);
    return output.slice(0, 200);
  }

  async readText(userId: string, relative: string): Promise<{ path: string; content: string; truncated: boolean }> {
    const root = this.rootFor(userId);
    const target = safePath(root, relative);
    const info = await stat(target);
    if (!info.isFile()) throw new Error('Это не файл');
    if (info.size > MAX_READ) {
      const content = await readFile(target, 'utf8');
      return { path: relative, content: content.slice(0, MAX_READ), truncated: true };
    }
    return { path: relative, content: await readFile(target, 'utf8'), truncated: false };
  }
}
