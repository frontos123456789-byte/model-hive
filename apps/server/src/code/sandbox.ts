import { spawn, execFile } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Branch } from '../types.js';
import type { WorkspaceManager } from './workspace.js';

export type SandboxMode = 'docker' | 'process';

export interface SandboxStatus {
  status: 'idle' | 'running' | 'failed';
  mode?: SandboxMode;
  url?: string;
  port?: number;
  logs: string[];
  error?: string;
}

interface SandboxInstance {
  key: string;
  projectId: string;
  branchId: string;
  mode: SandboxMode;
  port: number;
  url: string;
  child: ChildProcess | null;
  containerName?: string;
  logs: string[];
  startedAt: number;
  lastAccess: number;
}

interface SandboxOptions {
  /** "off" disables every execution of generated code (production default). */
  mode: 'auto' | 'docker' | 'process' | 'off';
  idleTimeoutMs: number;
  repoRoot: string;
  dataDir: string;
  workspace: WorkspaceManager;
}

function getFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (typeof address === 'object' && address) {
        const port = address.port;
        server.close(() => resolvePort(port));
      } else {
        server.close(() => reject(new Error('Не удалось выбрать порт')));
      }
    });
  });
}

function execText(command: string, args: string[], timeout = 5_000): Promise<{ ok: boolean; text: string }> {
  return new Promise((resolveExec) => {
    execFile(command, args, { timeout, windowsHide: true }, (error, stdout, stderr) => {
      resolveExec({ ok: !error, text: `${stdout}\n${stderr}`.trim() });
    });
  });
}

async function waitForHttp(url: string, timeoutMs: number, isAlive: () => boolean): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive()) return false;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(1_200), redirect: 'manual' });
      if (response.status > 0) return true;
    } catch {
      // Server not ready yet.
    }
    await new Promise((resolveSleep) => setTimeout(resolveSleep, 350));
  }
  return false;
}

export class SandboxManager {
  private readonly options: SandboxOptions;
  private readonly instances = new Map<string, SandboxInstance>();
  private dockerChecked = false;
  private dockerAvailable = false;
  private dockerImageAvailable = false;
  private nodePermissionSupported = false;
  private initialized = false;
  private cleaner: NodeJS.Timeout;

  constructor(options: SandboxOptions) {
    this.options = options;
    this.cleaner = setInterval(() => void this.cleanupIdle(), 60_000);
    this.cleaner.unref();
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    if (this.options.mode === 'off') {
      this.dockerChecked = true;
      this.initialized = true;
      console.log('[sandbox] disabled (SANDBOX_MODE=off): generated code is never executed');
      return;
    }
    await mkdir(join(this.options.dataDir, 'sandbox-tmp'), { recursive: true });
    const permissionCheck = await execText(process.execPath, ['--permission', '-e', 'process.exit(0)'], 5_000);
    this.nodePermissionSupported = permissionCheck.ok;
    if (!this.nodePermissionSupported) {
      console.warn('[sandbox] Node permission model is unavailable; server preview is disabled');
    }
    if (this.options.mode !== 'process') {
      const info = await execText('docker', ['info', '--format', '{{.ServerVersion}}'], 4_000);
      this.dockerAvailable = info.ok;
      if (this.dockerAvailable) {
        const image = await execText('docker', ['image', 'inspect', 'node:22-alpine', '--format', '{{.Id}}'], 4_000);
        this.dockerImageAvailable = image.ok;
      }
    }
    this.dockerChecked = true;
    this.initialized = true;
    console.log(
      `[sandbox] docker=${this.dockerAvailable && this.dockerImageAvailable ? 'ready' : 'unavailable'} process=${this.nodePermissionSupported ? 'ready' : 'unavailable'}`,
    );
  }

  get enabled(): boolean {
    return this.options.mode !== 'off';
  }

  capabilities(): { mode: SandboxMode | null; docker: boolean; process: boolean; note: string } {
    if (!this.enabled) {
      return {
        mode: null,
        docker: false,
        process: false,
        note: 'Server sandbox disabled on this deployment: generated server code is not executed. Static preview still works.',
      };
    }
    const docker = this.dockerAvailable && this.dockerImageAvailable;
    return {
      mode: docker ? 'docker' : this.nodePermissionSupported ? 'process' : null,
      docker,
      process: this.nodePermissionSupported,
      note: docker
        ? 'Docker: network=none, read-only FS, CPU/memory/PID limits.'
        : this.nodePermissionSupported
          ? 'Process fallback: Node permission model, clean env, outbound network guard, limits. Not a security boundary like a VM; use Docker in production.'
          : 'Server sandbox unavailable on this Node build.',
    };
  }

  private instanceKey(projectId: string, branchId: string): string {
    return `${projectId}:${branchId}`;
  }

  status(projectId: string, branchId: string): SandboxStatus {
    const instance = this.instances.get(this.instanceKey(projectId, branchId));
    if (!instance) return { status: 'idle', logs: [] };
    instance.lastAccess = Date.now();
    return {
      status: 'running',
      mode: instance.mode,
      url: instance.url,
      port: instance.port,
      logs: instance.logs.slice(-60),
    };
  }

  async start(projectId: string, branch: Branch): Promise<SandboxStatus> {
    if (branch.kind !== 'node') throw new Error('Песочница сервера доступна только для node-проектов');
    if (!this.enabled) {
      throw new Error('Серверная песочница отключена на этом деплое (нет изолированного runner). Доступно статическое превью и файлы в редакторе.');
    }
    const key = this.instanceKey(projectId, branch.id);
    const existing = this.instances.get(key);
    if (existing) {
      existing.lastAccess = Date.now();
      return this.status(projectId, branch.id);
    }
    await this.init();
    if (!this.nodePermissionSupported && !(this.dockerAvailable && this.dockerImageAvailable)) {
      throw new Error('Серверная песочница недоступна: нужен Docker или поддержка Node --permission');
    }

    const entry = branch.entry.replace(/\\/g, '/');
    if (!/\.(?:js|mjs|cjs)$/.test(entry)) {
      throw new Error('Для серверной песочницы точка входа должна быть .js/.mjs/.cjs');
    }
    const branchDir = this.options.workspace.branchDir(projectId, branch.id);
    const port = await getFreePort();
    const url = `http://127.0.0.1:${port}/`;
    const logs: string[] = [];
    const useDocker =
      this.dockerAvailable && this.dockerImageAvailable && this.options.mode !== 'process';

    if (!useDocker && this.options.mode === 'docker') {
      throw new Error('Docker-песочница недоступна. Установите Docker и образ node:22-alpine');
    }

    let child: ChildProcess | null = null;
    let containerName: string | undefined;
    const appendLog = (chunk: Buffer | string) => {
      const text = chunk.toString();
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        logs.push(line.slice(0, 500));
      }
      if (logs.length > 80) logs.splice(0, logs.length - 80);
    };

    try {
      if (useDocker) {
        containerName = `mh-${projectId.slice(0, 8)}-${branch.id.slice(0, 8)}`;
        const args = [
          'run',
          '--rm',
          '-d',
          '--name',
          containerName,
          '--network',
          'none',
          '--memory',
          '256m',
          '--memory-swap',
          '256m',
          '--cpus',
          '0.5',
          '--pids-limit',
          '96',
          '--read-only',
          '--tmpfs',
          '/tmp:rw,noexec,nosuid,size=32m',
          '--cap-drop',
          'ALL',
          '--security-opt',
          'no-new-privileges',
          '--user',
          '65534:65534',
          '-e',
          'PORT=3000',
          '-e',
          'HOST=0.0.0.0',
          '-e',
          'HOME=/tmp',
          '-v',
          `${resolve(branchDir)}:/app:ro`,
          '-w',
          '/app',
          '-p',
          `127.0.0.1:${port}:3000`,
          'node:22-alpine',
          'node',
          entry,
        ];
        const run = await execText('docker', args, 20_000);
        if (!run.ok) throw new Error(`Docker не смог запустить песочницу: ${run.text.slice(0, 800)}`);
      } else {
        if (!this.nodePermissionSupported) throw new Error('Node --permission недоступен');
        const tmpDir = join(this.options.dataDir, 'sandbox-tmp', `${projectId}-${branch.id}`);
        await mkdir(tmpDir, { recursive: true });
        const guardPath = resolve(this.options.repoRoot, 'sandbox', 'guard.cjs');
        const args = [
          '--permission',
          '--allow-net',
          `--allow-fs-read=${resolve(branchDir)}`,
          `--allow-fs-read=${guardPath}`,
          `--allow-fs-write=${tmpDir}`,
          '--max-old-space-size=192',
          '--require',
          guardPath,
          resolve(branchDir, entry),
        ];
        child = spawn(process.execPath, args, {
          cwd: branchDir,
          windowsHide: true,
          env: {
            PATH: process.env.PATH ?? '',
            SystemRoot: process.env.SystemRoot ?? '',
            WINDIR: process.env.WINDIR ?? '',
            TEMP: tmpDir,
            TMP: tmpDir,
            HOME: tmpDir,
            USERPROFILE: tmpDir,
            PORT: String(port),
            HOST: '127.0.0.1',
            NODE_ENV: 'production',
          },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        child.stdout?.on('data', appendLog);
        child.stderr?.on('data', appendLog);
      }

      const instance: SandboxInstance = {
        key,
        projectId,
        branchId: branch.id,
        mode: useDocker ? 'docker' : 'process',
        port,
        url,
        child,
        containerName,
        logs,
        startedAt: Date.now(),
        lastAccess: Date.now(),
      };
      this.instances.set(key, instance);

      const isAlive = () => {
        if (useDocker) return true;
        return Boolean(child && child.exitCode === null);
      };
      const ready = await waitForHttp(url, 18_000, isAlive);
      if (!ready) {
        let dockerLogs = '';
        if (useDocker && containerName) {
          const logsResult = await execText('docker', ['logs', '--tail', '40', containerName], 5_000);
          dockerLogs = logsResult.text;
          for (const line of dockerLogs.split(/\r?\n/)) if (line.trim()) logs.push(line.slice(0, 500));
        }
        await this.stop(projectId, branch.id);
        throw new Error(`Сервер не открыл порт. ${logs.slice(-5).join(' | ').slice(0, 900)}`);
      }
      logs.push(`[modelhive] sandbox ${instance.mode} ready on ${url}`);
      return this.status(projectId, branch.id);
    } catch (error) {
      if (child && child.exitCode === null) {
        child.kill();
      }
      if (containerName) {
        await execText('docker', ['rm', '-f', containerName], 8_000);
      }
      this.instances.delete(key);
      throw error;
    }
  }

  async stop(projectId: string, branchId: string): Promise<void> {
    const key = this.instanceKey(projectId, branchId);
    const instance = this.instances.get(key);
    if (!instance) return;
    this.instances.delete(key);
    if (instance.containerName) {
      await execText('docker', ['rm', '-f', instance.containerName], 10_000);
    }
    if (instance.child && instance.child.exitCode === null) {
      if (process.platform === 'win32' && instance.child.pid) {
        await execText('taskkill', ['/pid', String(instance.child.pid), '/T', '/F'], 8_000);
      } else {
        instance.child.kill('SIGKILL');
      }
    }
  }

  async stopProject(projectId: string): Promise<void> {
    const keys = [...this.instances.values()].filter((instance) => instance.projectId === projectId);
    await Promise.all(keys.map((instance) => this.stop(projectId, instance.branchId)));
  }

  async smokeTest(
    projectId: string,
    branch: Branch,
  ): Promise<{ ok: boolean; detail: string; mode?: SandboxMode; skipped?: boolean }> {
    if (!this.enabled) {
      return { ok: false, skipped: true, detail: 'Runtime-проверка пропущена: серверная песочница отключена на этом деплое' };
    }
    try {
      const state = await this.start(projectId, branch);
      await this.stop(projectId, branch.id);
      return {
        ok: true,
        mode: state.mode,
        detail: `Сервер поднялся в sandbox (${state.mode}) и ответил по HTTP на порту ${state.port}`,
      };
    } catch (error) {
      return {
        ok: false,
        detail: error instanceof Error ? error.message.slice(0, 1_000) : 'Sandbox не запустился',
      };
    }
  }

  private async cleanupIdle(): Promise<void> {
    const now = Date.now();
    for (const instance of [...this.instances.values()]) {
      if (now - instance.lastAccess > this.options.idleTimeoutMs) {
        await this.stop(instance.projectId, instance.branchId);
      }
    }
  }

  async shutdown(): Promise<void> {
    clearInterval(this.cleaner);
    await Promise.all([...this.instances.values()].map((instance) => this.stop(instance.projectId, instance.branchId)));
  }
}

export async function writeSandboxNote(dataDir: string, text: string): Promise<void> {
  await writeFile(join(dataDir, 'sandbox-note.txt'), text, 'utf8');
}
