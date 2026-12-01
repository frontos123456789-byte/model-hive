import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { JsonStore } from '../src/lib/jsonStore.js';

const dir = mkdtempSync(join(tmpdir(), 'mh-store-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('JsonStore', () => {
  it('keeps working after a failed change and leaves the data as it was', async () => {
    const store = new JsonStore<{ n: number }>(join(dir, 'fail.json'), () => ({ n: 0 }));
    await store.mutate((draft) => {
      draft.n = 1;
    });
    await expect(
      store.mutate((draft) => {
        draft.n = 99;
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    // The failed change is not applied, and later reads and writes still work.
    expect((await store.read()).n).toBe(1);
    await store.mutate((draft) => {
      draft.n = 2;
    });
    expect((await store.read()).n).toBe(2);
  });

  it('persists changes across instances', async () => {
    const file = join(dir, 'persist.json');
    const first = new JsonStore<{ items: string[] }>(file, () => ({ items: [] }));
    await first.mutate((draft) => {
      draft.items.push('a');
    });
    const second = new JsonStore<{ items: string[] }>(file, () => ({ items: [] }));
    expect((await second.read()).items).toEqual(['a']);
  });
});
