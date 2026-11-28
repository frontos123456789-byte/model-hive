import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../env.js';
import { requireUser, sendError } from '../http/guards.js';
import { RateLimiter, takeRateLimit } from '../http/rateLimit.js';
import { openSse } from '../lib/sse.js';
import type { ProfileRepository } from '../repositories/profiles.js';
import type { CodeProjectRepository } from '../repositories/codeProjects.js';
import type { CodeDirector } from './director.js';
import type { CodeEventHub } from './events.js';
import type { SandboxManager } from './sandbox.js';
import type { WorkspaceManager } from './workspace.js';
import { assertSafeRelativePath } from './workspace.js';
import { buildZip } from './zip.js';
import type { CodeProject } from '../types.js';
import type { LiveFile } from './parser.js';

const createSchema = z.object({
  brief: z.string().min(4).max(20_000),
  // Crew (roles on one page) is the default; "team" (sections) and "arena" remain available.
  mode: z.enum(['crew', 'team', 'arena']).optional(),
});
const followUpSchema = z.object({
  instruction: z.string().min(2).max(4_000),
});
const fileSchema = z.object({
  path: z.string().min(1).max(180),
  content: z.string().max(500_000),
});

function archiveEntries(project: CodeProject): { name: string; data: string }[] {
  const chosen =
    project.branches.find((branch) => branch.id === project.selectedBranchId && branch.files.length > 0) ??
    project.branches.find((branch) => branch.id === project.teamResultBranchId && branch.files.length > 0) ??
    null;
  const branches = chosen ? [chosen] : project.branches.filter((branch) => branch.files.length > 0);
  const entries: { name: string; data: string }[] = [];
  const multi = branches.length > 1;
  for (const branch of branches) {
    const folder = multi ? `${branch.modelLabel.replace(/[^\w\u0400-\u04FF.-]+/g, '_').slice(0, 40)}/` : '';
    for (const file of branch.files) {
      if (file.path.includes('..') || file.path.startsWith('/') || file.path.includes('\\')) continue;
      entries.push({ name: `${folder}${file.path}`, data: file.content });
    }
  }
  return entries;
}

function withPreview(project: CodeProject, drafts?: Map<string, LiveFile[]>) {
  return {
    ...project,
    branches: project.branches.map((branch) => ({
      ...branch,
      // Running branches: the director's in-memory drafts are newer than storage.
      ...(drafts?.has(branch.id) ? { liveFiles: drafts.get(branch.id) } : {}),
      previewPath:
        branch.kind === 'static'
          ? `/api/preview/static/${project.id}/${branch.id}/${branch.entry}`
          : null,
    })),
  };
}

export function registerCodeRoutes(
  app: FastifyInstance,
  deps: {
    profiles: ProfileRepository;
    codeRepo: CodeProjectRepository;
    director: CodeDirector;
    hub: CodeEventHub;
    sandbox: SandboxManager;
    workspace: WorkspaceManager;
  },
): void {
  const { profiles, codeRepo, director, hub, sandbox, workspace } = deps;
  // A Code Mode project fans out to several models at once: the most expensive
  // action in the app, so it gets a per-user hourly budget.
  const projectLimiter = new RateLimiter(config.rateLimits.codePerHour, 60 * 60_000);
  app.addHook('onClose', async () => projectLimiter.stop());

  app.post('/api/code/projects', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    if (!takeRateLimit(reply, projectLimiter, user.id, 'Лимит новых Code Mode проектов на этот час исчерпан.')) return;
    const parsed = createSchema.safeParse(request.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'Опишите задачу (от 4 символов)', 'VALIDATION');
    try {
      const project = await director.create(user.id, parsed.data.brief.trim(), parsed.data.mode ?? 'crew');
      return reply.code(201).send({ project: withPreview(project) });
    } catch (error) {
      return sendError(
        reply,
        503,
        error instanceof Error ? error.message : 'Не удалось собрать команду моделей',
        'DIRECTOR_UNAVAILABLE',
      );
    }
  });

  app.get('/api/code/projects', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    return { projects: await codeRepo.list(user.id) };
  });

  app.get('/api/code/projects/:id', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    const project = await codeRepo.get(user.id, id);
    if (!project) return sendError(reply, 404, 'Проект не найден', 'NOT_FOUND');
    return { project: withPreview(project, director.liveDrafts(id)) };
  });

  app.get('/api/code/projects/:id/events', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    const project = await codeRepo.get(user.id, id);
    if (!project) return sendError(reply, 404, 'Проект не найден', 'NOT_FOUND');

    const sse = openSse(reply);
    let active = true;
    const unsubscribe = hub.subscribe(id, (event) => {
      if (!active) return;
      sse.send(event.type, { ...(event.data as object), eventId: event.id, at: event.at }, event.id);
    });
    reply.raw.on('close', () => {
      active = false;
      unsubscribe();
    });
    sse.send('snapshot', { project: withPreview(project, director.liveDrafts(id)), connectedAt: new Date().toISOString() });
    sse.comment('live telemetry connected');
  });

  app.post('/api/code/projects/:id/cancel', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    const project = await codeRepo.get(user.id, id);
    if (!project) return sendError(reply, 404, 'Проект не найден', 'NOT_FOUND');
    const cancelled = director.cancel(user.id, id);
    if (!cancelled) return sendError(reply, 409, 'Проект уже завершён', 'NOT_RUNNING');
    return { ok: true };
  });

  app.put('/api/code/projects/:id/branches/:branchId/files', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id, branchId } = request.params as { id: string; branchId: string };
    const project = await codeRepo.get(user.id, id);
    if (!project) return sendError(reply, 404, 'Проект не найден', 'NOT_FOUND');
    if (director.isRunning(id)) return sendError(reply, 409, 'Дождитесь завершения работы режиссёра', 'PROJECT_BUSY');
    const branch = project.branches.find((entry) => entry.id === branchId);
    if (!branch) return sendError(reply, 404, 'Ветка не найдена', 'NOT_FOUND');
    const parsed = fileSchema.safeParse(request.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'Некорректный файл', 'VALIDATION');
    let safePath: string;
    try {
      safePath = assertSafeRelativePath(parsed.data.path);
    } catch (error) {
      return sendError(reply, 400, error instanceof Error ? error.message : 'Плохой путь', 'VALIDATION');
    }
    try {
      await workspace.writeFile(id, branchId, safePath, parsed.data.content);
      const normalized = parsed.data.content.replace(/\r\n/g, '\n');
      await codeRepo.mutateProject(user.id, id, (draft) => {
        const target = draft.branches.find((entry) => entry.id === branchId);
        if (!target) return;
        const file = target.files.find((entry) => entry.path === safePath);
        if (file) {
          file.content = normalized;
          file.additions = normalized ? normalized.split('\n').length : 0;
        } else {
          target.files.push({
            path: safePath,
            content: normalized,
            additions: normalized ? normalized.split('\n').length : 0,
            deletions: 0,
          });
        }
        target.detail = 'файл изменён вручную';
        target.validation = null;
        draft.updatedAt = new Date().toISOString();
      });
      hub.publish(id, 'file.updated', { branchId, path: safePath, content: normalized });
      return { ok: true, file: { path: safePath, content: normalized } };
    } catch (error) {
      return sendError(reply, 500, error instanceof Error ? error.message : 'Не удалось сохранить файл', 'FILE_WRITE');
    }
  });

  app.post('/api/code/projects/:id/select', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    if (director.isRunning(id)) return sendError(reply, 409, 'Проект ещё выполняется', 'PROJECT_BUSY');
    const parsed = z.object({ branchId: z.string() }).safeParse(request.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'branchId обязателен', 'VALIDATION');
    const project = await codeRepo.get(user.id, id);
    if (!project) return sendError(reply, 404, 'Проект не найден', 'NOT_FOUND');
    const branch = project.branches.find((entry) => entry.id === parsed.data.branchId);
    if (!branch) return sendError(reply, 404, 'Ветка не найдена', 'NOT_FOUND');
    await codeRepo.mutateProject(user.id, id, (draft) => {
      draft.selectedBranchId = branch.id;
      draft.status = branch.validation?.ok ? 'done' : 'failed';
      draft.phase = `Вручную выбрана ${branch.modelLabel}`;
      draft.error = branch.validation?.ok ? null : 'Выбранная ветка имеет ошибки валидации';
      for (const entry of draft.branches) {
        if (entry.id === branch.id) entry.status = 'selected';
        else if (entry.status === 'selected') entry.status = 'ready';
      }
      draft.updatedAt = new Date().toISOString();
    });
    await sandbox.stopProject(id).catch(() => undefined);
    hub.publish(id, 'selected', {
      branchId: branch.id,
      score: branch.score,
      valid: Boolean(branch.validation?.ok),
      reason: 'Ветка выбрана пользователем вручную',
      comparison: [],
    });
    return { ok: true };
  });

  app.get('/api/code/projects/:id/archive', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    const project = await codeRepo.get(user.id, id);
    if (!project) return sendError(reply, 404, 'Проект не найден', 'NOT_FOUND');
    const entries = archiveEntries(project);
    if (entries.length === 0) return sendError(reply, 409, 'Файлы ещё не готовы', 'NOT_READY');
    const zip = buildZip(entries);
    const filename = `${project.title.replace(/[^\w\u0400-\u04FF -]+/g, '').trim().slice(0, 60) || 'project'}.zip`;
    reply.header('content-type', 'application/zip');
    reply.header('content-disposition', `attachment; filename="project.zip"; filename*=UTF-8''${encodeURIComponent(filename)}`);
    return reply.send(zip);
  });

  app.post('/api/code/projects/:id/followup', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    if (!takeRateLimit(reply, projectLimiter, user.id, 'Лимит Code Mode на этот час исчерпан.')) return;
    const { id } = request.params as { id: string };
    const parsed = followUpSchema.safeParse(request.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'Опишите, что поправить', 'VALIDATION');
    try {
      const project = await director.followUp(user.id, id, parsed.data.instruction.trim());
      return { project: withPreview(project, director.liveDrafts(id)) };
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Не удалось доработать проект';
      const status = message.includes('не найден') ? 404 : message.includes('выполн') ? 409 : 400;
      return sendError(reply, status, message, status === 404 ? 'NOT_FOUND' : status === 409 ? 'PROJECT_BUSY' : 'NOT_READY');
    }
  });

  app.delete('/api/code/projects/:id', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    const project = await codeRepo.get(user.id, id);
    if (!project) return sendError(reply, 404, 'Проект не найден', 'NOT_FOUND');
    if (director.isRunning(id)) director.cancel(user.id, id);
    await sandbox.stopProject(id).catch(() => undefined);
    await Promise.all(project.branches.map((branch) => workspace.removeBranch(id, branch.id).catch(() => undefined)));
    const removed = await codeRepo.delete(user.id, id);
    hub.clear(id);
    return { ok: removed };
  });
}
