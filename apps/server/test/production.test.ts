import { describe, expect, it } from 'vitest';
import { productionConfigProblems } from '../src/env.js';
import { SandboxManager } from '../src/code/sandbox.js';
import type { WorkspaceManager } from '../src/code/workspace.js';
import type { Branch } from '../src/types.js';

const good = {
  SESSION_SECRET: 'a'.repeat(64),
  DEV_AUTH: 'false',
  MOCK_PROVIDER: 'false',
  SANDBOX_MODE: 'off',
  APP_URL: 'https://model-hive.vercel.app',
  WEB_ORIGIN: 'https://model-hive.vercel.app',
};

describe('production config validation', () => {
  it('accepts a complete production config', () => {
    expect(productionConfigProblems(good)).toEqual([]);
  });

  it('rejects missing, short and placeholder session secrets', () => {
    expect(productionConfigProblems({ ...good, SESSION_SECRET: undefined }).join()).toMatch(/SESSION_SECRET is required/);
    expect(productionConfigProblems({ ...good, SESSION_SECRET: 'short' }).join()).toMatch(/at least 32/);
    expect(productionConfigProblems({ ...good, SESSION_SECRET: 'replace-with-a-long-random-string' }).join()).toMatch(/at least 32/);
  });

  it('forbids demo provider and dev auth in production', () => {
    const problems = productionConfigProblems({ ...good, DEV_AUTH: 'true', MOCK_PROVIDER: 'true' }).join('\n');
    expect(problems).toMatch(/DEV_AUTH/);
    expect(problems).toMatch(/MOCK_PROVIDER/);
  });

  it('forbids the process sandbox fallback in production', () => {
    expect(productionConfigProblems({ ...good, SANDBOX_MODE: 'process' }).join()).toMatch(/SANDBOX_MODE/);
    expect(productionConfigProblems({ ...good, SANDBOX_MODE: 'auto' }).join()).toMatch(/SANDBOX_MODE/);
    expect(productionConfigProblems({ ...good, SANDBOX_MODE: undefined })).toEqual([]);
  });

  it('requires https public URLs', () => {
    expect(productionConfigProblems({ ...good, APP_URL: 'http://localhost:8787' }).join()).toMatch(/APP_URL must be an https/);
  });

  it('never echoes secret values in messages', () => {
    const secret = 'super-secret-but-too-short';
    expect(productionConfigProblems({ ...good, SESSION_SECRET: secret }).join()).not.toContain(secret);
  });
});

describe('disabled sandbox', () => {
  const sandbox = new SandboxManager({
    mode: 'off',
    idleTimeoutMs: 1_000,
    repoRoot: '.',
    dataDir: '.data-test-unused',
    workspace: {} as WorkspaceManager,
  });
  const branch = { id: 'b1', kind: 'node', entry: 'server.js' } as Branch;

  it('reports no execution capability', async () => {
    await sandbox.init();
    expect(sandbox.enabled).toBe(false);
    expect(sandbox.capabilities().mode).toBeNull();
  });

  it('refuses to start generated servers and skips smoke tests honestly', async () => {
    await expect(sandbox.start('p1', branch)).rejects.toThrow(/отключена/);
    const smoke = await sandbox.smokeTest('p1', branch);
    expect(smoke.skipped).toBe(true);
    expect(smoke.ok).toBe(false);
  });
});
