import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';

/**
 * Keeps DATA_DIR in a Postgres table, for hosts whose disk is wiped on every
 * restart (Render free, for example). The server keeps reading and writing
 * plain files; this mirror
 *  - restores every file from the database before the app starts,
 *  - uploads changed files and removes deleted ones shortly after a write,
 *    every 15 s as a safety net, and once more on shutdown.
 * Without DATABASE_URL nothing changes: the files on disk are the only copy.
 */

export interface SqlClient {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

interface Known {
  size: number;
  mtimeMs: number;
}

const SKIP_DIRS = new Set(['sandbox-tmp']);
const MAX_FILE_BYTES = 5_000_000;

let current: DataMirror | null = null;

/** Called after the server writes data; schedules an upload when a mirror is active. */
export function notifyDataChanged(): void {
  current?.schedule();
}

export class DataMirror {
  private readonly known = new Map<string, Known>();
  private running: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;
  private interval: NodeJS.Timeout | null = null;
  private stopped = false;
  lastError: string | null = null;

  constructor(
    private readonly dir: string,
    private readonly db: SqlClient,
    private readonly options: { debounceMs?: number; intervalMs?: number; log?: (message: string) => void } = {},
  ) {}

  private log(message: string): void {
    (this.options.log ?? console.log)(`[data-mirror] ${message}`);
  }

  async restore(): Promise<number> {
    await this.db.query(
      'CREATE TABLE IF NOT EXISTS mh_files (path text PRIMARY KEY, content bytea NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())',
    );
    const { rows } = await this.db.query('SELECT path, content FROM mh_files');
    await mkdir(this.dir, { recursive: true });
    for (const row of rows) {
      const path = String(row.path);
      if (!isSafeRelative(path)) continue;
      const target = join(this.dir, ...path.split('/'));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, row.content as Buffer);
      const info = await stat(target);
      this.known.set(path, { size: info.size, mtimeMs: info.mtimeMs });
    }
    this.log(`restored ${rows.length} files`);
    return rows.length;
  }

  start(): void {
    current = this;
    this.interval = setInterval(() => void this.sync(), this.options.intervalMs ?? 15_000);
    this.interval.unref();
  }

  schedule(): void {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.sync();
    }, this.options.debounceMs ?? 1_500);
    this.timer.unref();
  }

  /** Uploads what changed since the last sync. Serialized; errors are logged and retried next time. */
  sync(): Promise<void> {
    this.running = this.running.then(() => this.syncOnce()).catch((error: unknown) => {
      this.lastError = error instanceof Error ? error.message : String(error);
      this.log(`sync failed: ${this.lastError}`);
    });
    return this.running;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.interval) clearInterval(this.interval);
    this.timer = null;
    this.interval = null;
    await this.sync();
    if (current === this) current = null;
  }

  private async syncOnce(): Promise<void> {
    const seen = new Map<string, Known>();
    await this.walk(this.dir, seen);
    let uploaded = 0;
    for (const [path, info] of seen) {
      const before = this.known.get(path);
      if (before && before.size === info.size && before.mtimeMs === info.mtimeMs) continue;
      const content = await readFile(join(this.dir, ...path.split('/')));
      await this.db.query(
        'INSERT INTO mh_files (path, content, updated_at) VALUES ($1, $2, now()) ON CONFLICT (path) DO UPDATE SET content = EXCLUDED.content, updated_at = now()',
        [path, content],
      );
      this.known.set(path, info);
      uploaded += 1;
    }
    const removed = [...this.known.keys()].filter((path) => !seen.has(path));
    if (removed.length) {
      await this.db.query('DELETE FROM mh_files WHERE path = ANY($1::text[])', [removed]);
      for (const path of removed) this.known.delete(path);
    }
    if (uploaded || removed.length) this.log(`saved ${uploaded}, removed ${removed.length}`);
    this.lastError = null;
  }

  private async walk(dir: string, seen: Map<string, Known>): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      const path = relative(this.dir, full).split(sep).join('/');
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) await this.walk(full, seen);
      } else if (entry.isFile() && !entry.name.endsWith('.tmp')) {
        try {
          const info = await stat(full);
          if (info.size <= MAX_FILE_BYTES) seen.set(path, { size: info.size, mtimeMs: info.mtimeMs });
        } catch {
          // Removed between readdir and stat: treated as deleted.
        }
      }
    }
  }
}

function isSafeRelative(path: string): boolean {
  return path.length > 0 && !path.startsWith('/') && !path.includes('\\') && path.split('/').every((part) => part && part !== '..' && part !== '.');
}

/** Connects to DATABASE_URL (Neon and other hosted Postgres need TLS) and restores DATA_DIR. */
export async function startDataMirror(dir: string, url: string): Promise<{ mirror: DataMirror; close: () => Promise<void> }> {
  const { default: pg } = await import('pg');
  const pool = new pg.Pool({ connectionString: url, max: 2, idleTimeoutMillis: 30_000, connectionTimeoutMillis: 15_000 });
  pool.on('error', (error) => console.warn(`[data-mirror] idle client error: ${error.message}`));
  const mirror = new DataMirror(dir, pool);
  await mirror.restore();
  mirror.start();
  return {
    mirror,
    close: async () => {
      await mirror.stop();
      await pool.end();
    },
  };
}
