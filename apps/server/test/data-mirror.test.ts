import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { DataMirror, type SqlClient } from '../src/lib/dataMirror.js';

/** Stands in for the mh_files table. */
class FakeDb implements SqlClient {
  readonly rows = new Map<string, Buffer>();
  async query(text: string, values: unknown[] = []) {
    if (text.startsWith('CREATE TABLE')) return { rows: [] };
    if (text.startsWith('SELECT')) return { rows: [...this.rows].map(([path, content]) => ({ path, content })) };
    if (text.startsWith('INSERT')) {
      this.rows.set(String(values[0]), Buffer.from(values[1] as Buffer));
      return { rows: [] };
    }
    if (text.startsWith('DELETE')) {
      for (const path of values[0] as string[]) this.rows.delete(path);
      return { rows: [] };
    }
    throw new Error(`unexpected SQL: ${text}`);
  }
}

describe('data mirror', () => {
  const root = mkdtempSync(join(tmpdir(), 'mh-mirror-'));
  afterAll(() => rmSync(root, { recursive: true, force: true }));
  const quiet = { log: () => undefined };

  it('uploads new and changed files, removes deleted ones, skips temp files', async () => {
    const dir = join(root, 'a');
    mkdirSync(join(dir, 'workspaces', 'p1'), { recursive: true });
    mkdirSync(join(dir, 'sandbox-tmp'), { recursive: true });
    writeFileSync(join(dir, 'profiles.json'), '{"profiles":[1]}');
    writeFileSync(join(dir, 'workspaces', 'p1', 'index.html'), '<h1>hi</h1>');
    writeFileSync(join(dir, 'chats.json.123.tmp'), 'half-written');
    writeFileSync(join(dir, 'sandbox-tmp', 'x.js'), 'temp');
    const db = new FakeDb();
    const mirror = new DataMirror(dir, db, quiet);
    await mirror.restore();
    await mirror.sync();
    expect([...db.rows.keys()].sort()).toEqual(['profiles.json', 'workspaces/p1/index.html']);

    writeFileSync(join(dir, 'profiles.json'), '{"profiles":[1,2]}');
    rmSync(join(dir, 'workspaces', 'p1', 'index.html'));
    await mirror.sync();
    expect(db.rows.get('profiles.json')?.toString()).toBe('{"profiles":[1,2]}');
    expect(db.rows.has('workspaces/p1/index.html')).toBe(false);
    await mirror.stop();
  });

  it('restores everything into an empty disk and does not re-upload it', async () => {
    const db = new FakeDb();
    db.rows.set('chats.json', Buffer.from('{"sessions":["s"]}'));
    db.rows.set('workspaces/p/a.txt', Buffer.from('файл'));
    db.rows.set('../escape.txt', Buffer.from('no'));
    const dir = join(root, 'b');
    const mirror = new DataMirror(dir, db, quiet);
    await mirror.restore();
    expect(readFileSync(join(dir, 'chats.json'), 'utf8')).toBe('{"sessions":["s"]}');
    expect(readFileSync(join(dir, 'workspaces', 'p', 'a.txt'), 'utf8')).toBe('файл');
    expect(existsSync(join(root, 'escape.txt'))).toBe(false);

    let writes = 0;
    const original = db.query.bind(db);
    db.query = async (text, values) => {
      if (text.startsWith('INSERT') || text.startsWith('DELETE')) writes += 1;
      return original(text, values);
    };
    await mirror.sync();
    expect(writes).toBe(0);
    await mirror.stop();
  });
});
