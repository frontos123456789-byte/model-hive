import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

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
  }

  async read(): Promise<T> {
    await this.init();
    await this.queue;
    return structuredClone(this.data);
  }

  async mutate(mutator: (draft: T) => T | void): Promise<T> {
    await this.init();
    this.queue = this.queue.then(async () => {
      const draft = structuredClone(this.data);
      const result = mutator(draft);
      this.data = result ?? draft;
      await this.write(this.data);
    });
    await this.queue;
    return structuredClone(this.data);
  }
}

export async function writeJsonAtomic(filePath: string, value: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(value, null, 2), 'utf8');
  await rename(tmp, filePath);
}
