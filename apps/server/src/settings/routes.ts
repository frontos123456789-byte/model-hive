import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../env.js';
import { requireUser, sendError } from '../http/guards.js';
import type { ProfileRepository } from '../repositories/profiles.js';
import type { ModelRouter } from '../routing/router.js';
import type { SandboxManager } from '../code/sandbox.js';
import { PROVIDER_LABELS, TASK_LABELS } from '../models/catalog.js';
import { CONNECTORS, getConnector } from '../mcp/registry.js';
import type { FilesystemConnector } from '../mcp/filesystem.js';
import type { McpBinding } from '../types.js';
import { toPublicProfile } from '../repositories/profiles.js';
import { toolCatalog } from '../agent/registry.js';

const patchSchema = z.object({
  stylePrompt: z.string().max(4_000).optional(),
  theme: z.enum(['dark', 'light', 'system']).optional(),
  name: z.string().min(1).max(80).optional(),
  agent: z
    .object({
      tools: z.record(z.string(), z.boolean()),
      maxSteps: z.number().int().min(1).max(40),
    })
    .optional(),
});
const personaSchema = z.object({
  name: z.string().min(1).max(40),
  prompt: z.string().min(1).max(4_000),
});

function publicProfile(profile: Parameters<typeof toPublicProfile>[0]) {
  return toPublicProfile(profile);
}

export function registerSettingsRoutes(
  app: FastifyInstance,
  deps: {
    profiles: ProfileRepository;
    router: ModelRouter;
    sandbox: SandboxManager;
    filesystem: FilesystemConnector;
  },
): void {
  const { profiles, router, sandbox, filesystem } = deps;

  app.patch('/api/profile', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const parsed = patchSchema.safeParse(request.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'Некорректные настройки', 'VALIDATION');
    try {
      const profile = await profiles.update(user.id, parsed.data);
      return { user: publicProfile(profile) };
    } catch (error) {
      return sendError(reply, 404, error instanceof Error ? error.message : 'Профиль не найден', 'NOT_FOUND');
    }
  });

  app.post('/api/profile/personas', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const parsed = personaSchema.safeParse(request.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'У персоны нужны имя и текст', 'VALIDATION');
    if ((user.personas?.length ?? 0) >= 24) return sendError(reply, 409, 'Можно сохранить не больше 24 персон', 'LIMIT');
    try {
      const profile = await profiles.addPersona(user.id, parsed.data);
      return reply.code(201).send({ user: publicProfile(profile) });
    } catch (error) {
      return sendError(reply, 400, error instanceof Error ? error.message : 'Не удалось сохранить', 'VALIDATION');
    }
  });

  app.patch('/api/profile/personas/:id', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    const parsed = personaSchema.safeParse(request.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'У персоны нужны имя и текст', 'VALIDATION');
    try {
      const profile = await profiles.updatePersona(user.id, id, parsed.data);
      return { user: publicProfile(profile) };
    } catch (error) {
      return sendError(reply, 404, error instanceof Error ? error.message : 'Персона не найдена', 'NOT_FOUND');
    }
  });

  app.delete('/api/profile/personas/:id', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    try {
      const profile = await profiles.deletePersona(user.id, id);
      return { user: publicProfile(profile) };
    } catch (error) {
      return sendError(reply, 404, error instanceof Error ? error.message : 'Персона не найдена', 'NOT_FOUND');
    }
  });

  app.get('/api/agent/tools', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    return { tools: toolCatalog(), agent: user.agent };
  });

  app.get('/api/models', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const models = router.runtime.snapshot();
    return {
      models,
      configuredCount: router.configuredCount(),
      mockProvider: config.mockProvider,
      providers: PROVIDER_LABELS,
      taskLabels: TASK_LABELS,
      sandbox: sandbox.capabilities(),
      demoNote: config.mockProvider
        ? 'MOCK_PROVIDER включён: в пуле есть локальные demo-модели. Они не обращаются к внешним API.'
        : null,
    };
  });

  app.get('/api/mcp/connectors', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const bindings = new Map(user.mcp.map((binding) => [binding.connectorId, binding]));
    return {
      connectors: CONNECTORS.map((connector) => ({
        ...connector,
        connected: bindings.get(connector.id)?.enabled ?? false,
        connectedAt: bindings.get(connector.id)?.connectedAt ?? null,
      })),
      note: 'Встроенный filesystem-коннектор работает (read-only). Агент в чате вызывает свои инструменты. Remote MCP (браузер, GitHub, Notion) всё ещё в планах.',
    };
  });

  app.post('/api/mcp/connectors/:id/connect', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    const connector = getConnector(id);
    if (!connector) return sendError(reply, 404, 'Коннектор не найден', 'NOT_FOUND');
    if (connector.status !== 'available') {
      return sendError(reply, 501, `${connector.name}: transport ещё не реализован (TODO)`, 'NOT_IMPLEMENTED');
    }
    if (connector.id === 'filesystem') await filesystem.connect(user.id);
    const binding: McpBinding = {
      connectorId: connector.id,
      enabled: true,
      connectedAt: new Date().toISOString(),
    };
    const profile = await profiles.setMcpBinding(user.id, binding);
    return { connected: true, user: publicProfile(profile) };
  });

  app.delete('/api/mcp/connectors/:id', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    const connector = getConnector(id);
    if (!connector) return sendError(reply, 404, 'Коннектор не найден', 'NOT_FOUND');
    const profile = await profiles.removeMcpBinding(user.id, id);
    return { connected: false, user: publicProfile(profile) };
  });

  app.post('/api/mcp/connectors/filesystem/tools/:tool', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    if (!user.mcp.some((binding) => binding.connectorId === 'filesystem' && binding.enabled)) {
      return sendError(reply, 409, 'Сначала подключите filesystem-коннектор', 'NOT_CONNECTED');
    }
    const { tool } = request.params as { tool: string };
    const body = (request.body ?? {}) as { path?: string };
    try {
      if (tool === 'list_files') {
        return { tool, result: await filesystem.listFiles(user.id) };
      }
      if (tool === 'read_file') {
        if (typeof body.path !== 'string') return sendError(reply, 400, 'path обязателен', 'VALIDATION');
        return { tool, result: await filesystem.readText(user.id, body.path) };
      }
      return sendError(reply, 404, 'Инструмент не найден', 'NOT_FOUND');
    } catch (error) {
      return sendError(reply, 400, error instanceof Error ? error.message : 'Ошибка инструмента', 'TOOL_ERROR');
    }
  });

}
