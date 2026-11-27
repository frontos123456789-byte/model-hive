import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../env.js';
import type { ProfileRepository } from '../repositories/profiles.js';
import { ChatRepository, newChatMessage } from '../repositories/chats.js';
import type { ModelRouter } from '../routing/router.js';
import { AllModelsFailedError } from '../routing/router.js';
import type { ChatMessage, MessageRoute, ModelPublic } from '../types.js';
import { openSse } from '../lib/sse.js';
import { requireUser, sendError } from '../http/guards.js';
import { RateLimiter, takeRateLimit } from '../http/rateLimit.js';
import { buildChatMessages } from './prompts.js';

const createSchema = z.object({ title: z.string().max(100).optional() });
const messageSchema = z.object({
  content: z.string().min(1).max(60_000),
  temperature: z.number().min(0).max(2).optional(),
});

function publicModel(model: ModelPublic) {
  return {
    id: model.id,
    label: model.label,
    provider: model.provider,
    providerLabel: model.provider,
    color: model.color,
    demo: Boolean(model.demo),
    contextWindow: model.contextWindow,
  };
}

export function registerChatRoutes(
  app: FastifyInstance,
  deps: { profiles: ProfileRepository; chats: ChatRepository; router: ModelRouter },
): void {
  const { profiles, chats, router } = deps;
  // Running generations by session. Proxies (e.g. the Vercel rewrite) do not
  // always forward a client disconnect upstream, so "stop" must be explicit.
  const active = new Map<string, { userId: string; controller: AbortController }>();
  // Every message costs provider quota, so each user gets a budget per minute.
  const messageLimiter = new RateLimiter(config.rateLimits.chatPerMinute, 60_000);
  app.addHook('onClose', async () => messageLimiter.stop());

  app.post('/api/chat/sessions/:id/stop', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    const running = active.get(id);
    if (!running || running.userId !== user.id) return { stopped: false };
    running.controller.abort();
    return { stopped: true };
  });

  app.get('/api/chat/sessions', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    return { sessions: await chats.list(user.id) };
  });

  app.post('/api/chat/sessions', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const body = createSchema.safeParse(request.body ?? {});
    if (!body.success) return sendError(reply, 400, 'Некорректное название', 'VALIDATION');
    const session = await chats.create(user.id, body.data.title ?? 'Новый чат');
    return reply.code(201).send({ session });
  });

  app.get('/api/chat/sessions/:id', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    const session = await chats.get(user.id, id);
    if (!session) return sendError(reply, 404, 'Чат не найден', 'NOT_FOUND');
    return { session };
  });

  app.patch('/api/chat/sessions/:id', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    const body = z.object({ title: z.string().min(1).max(100) }).safeParse(request.body ?? {});
    if (!body.success) return sendError(reply, 400, 'Некорректное название', 'VALIDATION');
    const ok = await chats.rename(user.id, id, body.data.title);
    if (!ok) return sendError(reply, 404, 'Чат не найден', 'NOT_FOUND');
    return { ok: true };
  });

  app.delete('/api/chat/sessions/:id', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    const ok = await chats.delete(user.id, id);
    if (!ok) return sendError(reply, 404, 'Чат не найден', 'NOT_FOUND');
    return { ok: true };
  });

  app.post('/api/chat/sessions/:id/messages', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    if (!takeRateLimit(reply, messageLimiter, user.id, 'Слишком много сообщений подряд.')) return;
    const { id } = request.params as { id: string };
    const parsed = messageSchema.safeParse(request.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'Сообщение пустое или слишком длинное', 'VALIDATION');
    const session = await chats.get(user.id, id);
    if (!session) return sendError(reply, 404, 'Чат не найден', 'NOT_FOUND');

    const userMessage = newChatMessage('user', parsed.data.content.trim());
    await chats.appendMessage(user.id, id, userMessage);
    const history = [...session.messages, userMessage];

    const assistantId = randomUUID();
    const controller = new AbortController();
    const sse = openSse(reply);
    let finished = false;
    let content = '';
    let routeTask: MessageRoute['task'] = 'chat';
    let routeConfidence = 0;
    let routeModelId = '';
    let routeSwitches = 0;
    let routeUsage: MessageRoute['usage'];
    let currentModel: ReturnType<typeof publicModel> | null = null;

    const currentRoute = (): MessageRoute | null =>
      routeModelId
        ? {
            task: routeTask,
            confidence: routeConfidence,
            modelId: routeModelId,
            switches: routeSwitches,
            usage: routeUsage,
          }
        : null;

    const onClose = () => {
      if (!finished) controller.abort();
    };
    reply.raw.on('close', onClose);
    active.get(id)?.controller.abort();
    active.set(id, { userId: user.id, controller });

    sse.send('meta', {
      sessionId: id,
      userMessage,
      assistantMessageId: assistantId,
    });

    try {
      for await (const event of router.stream({
        messages: buildChatMessages(history, user.stylePrompt),
        purpose: 'chat',
        signal: controller.signal,
        temperature: parsed.data.temperature,
      })) {
        if (event.type === 'classified') {
          routeTask = event.classification.task;
          routeConfidence = event.classification.confidence;
          sse.send('classified', {
            task: event.classification.task,
            confidence: event.classification.confidence,
            reason: event.classification.reason,
            latencyMs: event.classification.latencyMs,
          });
        } else if (event.type === 'route') {
          currentModel = publicModel(event.model);
          routeModelId = event.model.id;
          routeSwitches = event.attempt;
          sse.send('route', { model: currentModel, attempt: event.attempt, reason: event.reason });
        } else if (event.type === 'warning') {
          sse.send('warning', {
            modelId: event.modelId,
            modelLabel: event.modelLabel,
            message: event.message,
            status: event.status,
          });
        } else if (event.type === 'delta' && event.content) {
          content += event.content;
          sse.send('delta', { content: event.content });
        } else if (event.type === 'usage') {
          routeUsage = { inputTokens: event.inputTokens, outputTokens: event.outputTokens };
          sse.send('usage', { inputTokens: event.inputTokens, outputTokens: event.outputTokens });
        } else if (event.type === 'done') {
          routeModelId = event.modelId;
          routeSwitches = event.switches;
          routeUsage = event.usage;
        }
      }

      const assistant: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        content,
        createdAt: new Date().toISOString(),
        modelId: currentModel?.id,
        modelLabel: currentModel?.label,
        route: currentRoute() ?? undefined,
      };
      await chats.appendMessage(user.id, id, assistant);
      finished = true;
      sse.send('done', { message: assistant, route: currentRoute() });
    } catch (error) {
      if (controller.signal.aborted) {
        finished = true;
        if (content.trim()) {
          const assistant: ChatMessage = {
            id: assistantId,
            role: 'assistant',
            content,
            createdAt: new Date().toISOString(),
            modelId: currentModel?.id,
            modelLabel: currentModel?.label,
            stopped: true,
            route: currentRoute() ?? undefined,
          };
          await chats.appendMessage(user.id, id, assistant);
        }
        sse.send('stopped', { content });
      } else {
        const message =
          error instanceof AllModelsFailedError
            ? `${error.message} Попробуйте ещё раз позже или проверьте ключи провайдеров в настройках.`
            : 'Не удалось получить ответ. Попробуйте ещё раз.';
        request.log.error({ error }, 'chat stream failed');
        finished = true;
        const assistant: ChatMessage = {
          id: assistantId,
          role: 'assistant',
          content,
          createdAt: new Date().toISOString(),
          modelId: currentModel?.id,
          modelLabel: currentModel?.label,
          error: message,
          route: currentRoute() ?? undefined,
        };
        await chats.appendMessage(user.id, id, assistant);
        sse.send('error', { message, partial: content });
      }
    } finally {
      finished = true;
      reply.raw.off('close', onClose);
      if (active.get(id)?.controller === controller) active.delete(id);
      sse.close();
    }
  });
}
