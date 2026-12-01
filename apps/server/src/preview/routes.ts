import { extname, posix } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { config } from '../env.js';
import type { ProfileRepository } from '../repositories/profiles.js';
import type { CodeProjectRepository } from '../repositories/codeProjects.js';
import type { WorkspaceManager } from '../code/workspace.js';
import type { SandboxManager } from '../code/sandbox.js';
import type { CodeEventHub } from '../code/events.js';
import { requireUser, sendError } from '../http/guards.js';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

export function previewCsp(host: string): string {
  const origins = [...new Set([`http://${host}`, `https://${host}`, config.appUrl, config.webOrigin])].join(' ');
  return [
    // Same flags as the <iframe sandbox="allow-scripts"> in the UI, enforced by
    // the response itself: a preview URL opened directly in a tab still runs
    // in an opaque origin and cannot act as the app's origin.
    'sandbox allow-scripts',
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' 'self' ${origins}`,
    `style-src 'unsafe-inline' 'self' ${origins}`,
    `img-src data: blob: 'self' ${origins}`,
    `font-src data: 'self' ${origins}`,
    `media-src data: blob: 'self' ${origins}`,
    "connect-src 'none'",
    `worker-src blob: 'self' ${origins}`,
    "frame-src 'none'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}



function localRef(entry: string, raw: string): string | null {
  if (/^(?:[a-z]+:)?\/\//i.test(raw) || raw.startsWith('#') || raw.startsWith('data:')) return null;
  const clean = raw.split(/[?#]/)[0] ?? '';
  if (!clean) return null;
  try {
    const decoded = decodeURIComponent(clean);
    return decoded.startsWith('/')
      ? posix.normalize(decoded.slice(1))
      : posix.normalize(posix.join(posix.dirname(entry), decoded));
  } catch {
    return null;
  }
}

/**
 * Sandboxed documents without allow-same-origin have an opaque origin, which
 * makes their own stylesheet/script subresources cross-origin. Inline every
 * local asset into the entry HTML so previews work reliably while keeping the
 * iframe sandbox and CSP connect-src 'none' intact.
 */
async function inlineLocalAssets(
  html: string,
  entry: string,
  projectId: string,
  branchId: string,
  workspace: WorkspaceManager,
): Promise<string> {
  let output = html;
  const links = [...html.matchAll(/<link\b[^>]*>/gi)];
  for (const match of links) {
    const tag = match[0];
    if (!/rel=["']stylesheet["']/i.test(tag)) continue;
    const href = tag.match(/href=["']([^"']+)["']/i)?.[1];
    if (!href) continue;
    const rel = localRef(entry, href);
    if (!rel) continue;
    try {
      const css = await workspace.readFile(projectId, branchId, rel);
      output = output.replace(tag, `<style data-inlined-from="${rel}">${css.replace(/<\/style/gi, '<\\/style')}</style>`);
    } catch {
      // Leave a missing asset as-is; validation/console will expose it.
    }
  }
  const scripts = [...html.matchAll(/<script\b([^>]*?)\bsrc=["']([^"']+)["']([^>]*)><\/script>/gi)];
  for (const match of scripts) {
    const src = match[2];
    if (!src) continue;
    const rel = localRef(entry, src);
    if (!rel) continue;
    try {
      const js = await workspace.readFile(projectId, branchId, rel);
      const type = /type=["']module["']/i.test(match[1] ?? '') ? ' type="module"' : '';
      output = output.replace(
        match[0],
        `<script${type} data-inlined-from="${rel}">${js.replace(/<\/script/gi, '<\\/script')}</script>`,
      );
    } catch {
      // Missing script will surface in validation.
    }
  }
  return output;
}

export function registerPreviewRoutes(
  app: FastifyInstance,
  deps: {
    profiles: ProfileRepository;
    codeRepo: CodeProjectRepository;
    workspace: WorkspaceManager;
    sandbox: SandboxManager;
    hub: CodeEventHub;
  },
): void {
  const { profiles, codeRepo, workspace, sandbox, hub } = deps;

  app.get('/api/preview/static/:projectId/:branchId/*', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { projectId, branchId } = request.params as { projectId: string; branchId: string };
    const rawPath = (request.params as Record<string, string>)['*'] ?? '';
    const project = await codeRepo.get(user.id, projectId);
    if (!project) return sendError(reply, 404, 'Проект не найден', 'NOT_FOUND');
    const branch = project.branches.find((entry) => entry.id === branchId);
    if (!branch) return sendError(reply, 404, 'Ветка не найдена', 'NOT_FOUND');
    const relative = rawPath || branch.entry;
    try {
      let content = await workspace.readFile(projectId, branchId, relative);
      const extension = extname(relative).toLowerCase();
      if (extension === '.html' || extension === '.htm') {
        content = await inlineLocalAssets(content, relative, projectId, branchId, workspace);
      }
      reply
        .header('Content-Type', MIME[extension] ?? 'application/octet-stream')
        .header('Cache-Control', 'no-store')
        .header('X-Content-Type-Options', 'nosniff')
        .header('Cross-Origin-Resource-Policy', 'cross-origin')
        // A sandboxed iframe (no allow-same-origin) has an opaque origin, so its
        // own JS/CSS subresources are cross-origin requests. Public asset CORS
        // is required; the iframe still cannot reach the parent or the network.
        .header('Access-Control-Allow-Origin', '*')
        .header('Content-Security-Policy', previewCsp(request.headers.host ?? ''));
      return reply.send(content);
    } catch {
      return sendError(reply, 404, 'Файл не найден', 'NOT_FOUND');
    }
  });

  app.get('/api/code/projects/:id/branches/:branchId/preview/status', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id, branchId } = request.params as { id: string; branchId: string };
    const project = await codeRepo.get(user.id, id);
    if (!project) return sendError(reply, 404, 'Проект не найден', 'NOT_FOUND');
    if (!project.branches.some((branch) => branch.id === branchId)) return sendError(reply, 404, 'Ветка не найдена', 'NOT_FOUND');
    return { sandbox: sandbox.status(id, branchId) };
  });

  app.post('/api/code/projects/:id/branches/:branchId/preview/start', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id, branchId } = request.params as { id: string; branchId: string };
    const project = await codeRepo.get(user.id, id);
    if (!project) return sendError(reply, 404, 'Проект не найден', 'NOT_FOUND');
    const branch = project.branches.find((entry) => entry.id === branchId);
    if (!branch) return sendError(reply, 404, 'Ветка не найдена', 'NOT_FOUND');
    try {
      const status = await sandbox.start(id, branch);
      hub.publish(id, 'sandbox', { branchId, ...status });
      await codeRepo.mutateProject(user.id, id, (draft) => {
        draft.sandbox = { status: status.status, url: status.url, port: status.port };
      });
      return { sandbox: status };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Sandbox не запустился';
      hub.publish(id, 'sandbox', { branchId, status: 'failed', error: message, logs: [] });
      await codeRepo.mutateProject(user.id, id, (draft) => {
        draft.sandbox = { status: 'failed', error: message };
      });
      return sendError(reply, 422, message, 'SANDBOX_FAILED');
    }
  });

  app.post('/api/code/projects/:id/branches/:branchId/preview/stop', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id, branchId } = request.params as { id: string; branchId: string };
    const project = await codeRepo.get(user.id, id);
    if (!project) return sendError(reply, 404, 'Проект не найден', 'NOT_FOUND');
    await sandbox.stop(id, branchId);
    await codeRepo.mutateProject(user.id, id, (draft) => {
      draft.sandbox = { status: 'idle' };
    });
    hub.publish(id, 'sandbox', { branchId, status: 'idle', logs: [] });
    return { ok: true };
  });

  app.get('/api/sandbox/capabilities', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    return { capabilities: sandbox.capabilities() };
  });
}
