import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { notifyDataChanged } from './dataMirror.js';

/**
 * Small JSON document store with serialized, atomic writes. It is deliberately
 * not a database: enough for profiles, chats, code workspaces and demo scale.
 */
export class JsonStore<T> {
  private data!: T;
  private ready: Promise<void> | null = null;
  private queue: Promise<void> = Promise.resolve();
  private readonly filePath: string;
  private readonly initial: () => T;

  constructor(filePath: string, initial: () => T) {
    this.filePath = filePath;
    this.initial = initial;
  }

  async init(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      await mkdir(dirname(this.filePath), { recursive: true });
      try {
        const raw = await readFile(this.filePath, 'utf8');
        this.data = JSON.parse(raw) as T;
      } catch {
        this.data = this.initial();
        await this.write(this.data);
      }
    })();
    return this.ready;
  }

  private async write(data: T): Promise<void> {
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(data, null, 2), 'utf8');
    await rename(tmp, this.filePath);
    notifyDataChanged();
  }

  async read(): Promise<T> {
    await this.init();
    await this.queue;
    return structuredClone(this.data);
  }

  /**
   * Applies one change and writes it to disk. A failing mutator or write is
   * reported only to the caller of that change: the in-memory data stays as it
   * was before it, and the queue keeps serving later reads and writes.
   */
  async mutate(mutator: (draft: T) => T | void): Promise<T> {
    await this.init();
    const task = this.queue.then(async () => {
      const draft = structuredClone(this.data);
      const next = mutator(draft) ?? draft;
      await this.write(next);
      this.data = next;
    });
    this.queue = task.catch(() => undefined);
    await task;
    return structuredClone(this.data);
  }
}

export async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
  await rename(tmp, filePath);
  notifyDataChanged();
}
