import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from '../env.js';
import type { ProfileRepository } from '../repositories/profiles.js';
import { ChatRepository, newChatMessage, sessionToMarkdown, titleFrom } from '../repositories/chats.js';
import type { ModelRouter } from '../routing/router.js';
import { AllModelsFailedError } from '../routing/router.js';
import type { AgentTrace, ChatMessage, ChatRouting, MessageRoute, ModelPreference, ModelPublic, UserProfile } from '../types.js';
import { openSse } from '../lib/sse.js';
import { requireUser, sendError } from '../http/guards.js';
import { RateLimiter, takeRateLimit } from '../http/rateLimit.js';
import { buildChatMessages } from './prompts.js';
import { runAgentLoop } from '../agent/loop.js';
import { toolsFor } from '../agent/registry.js';
import { runOrchestrator } from '../orchestrator/run.js';
import { MODEL_CATALOG } from '../models/catalog.js';
import type { NoteRepository } from '../agent/notes.js';
import { normalizeAgent } from '../agent/prefs.js';

const createSchema = z.object({ title: z.string().max(100).optional() });
const preferenceSchema = z.enum(['auto', 'fast', 'smart', 'code']);
const messageSchema = z.object({
  content: z.string().min(1).max(60_000),
  temperature: z.number().min(0).max(2).optional(),
  preference: preferenceSchema.optional(),
  modelId: z.string().min(1).max(80).optional(),
  personaId: z.string().min(1).max(80).nullable().optional(),
  agent: z.boolean().optional(),
});
const patchSchema = z
  .object({
    title: z.string().min(1).max(100).optional(),
    pinned: z.boolean().optional(),
    routing: z
      .object({
        mode: z.enum(['auto', 'fast', 'smart', 'code', 'model']),
        modelId: z.string().max(80).nullable().optional(),
        temperature: z.number().min(0).max(2),
        personaId: z.string().max(80).nullable().optional(),
        agent: z.boolean().optional(),
      })
      .optional(),
  })
  .refine((value) => value.title !== undefined || value.pinned !== undefined || value.routing !== undefined, {
    message: 'empty',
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

function routingFrom(body: {
  preference?: ModelPreference;
  modelId?: string;
  temperature?: number;
  personaId?: string | null;
  agent?: boolean;
}, previous?: ChatRouting): ChatRouting {
  const modelId = body.modelId ?? null;
  return {
    mode: modelId ? 'model' : body.preference ?? previous?.mode ?? 'auto',
    modelId,
    temperature: body.temperature ?? previous?.temperature ?? 0.7,
    personaId: body.personaId === undefined ? previous?.personaId ?? null : body.personaId,
    agent: body.agent === undefined ? Boolean(previous?.agent) : body.agent,
  };
}

export function registerChatRoutes(
  app: FastifyInstance,
  deps: { profiles: ProfileRepository; chats: ChatRepository; router: ModelRouter; notes: NoteRepository; toolLimiter: RateLimiter },
): void {
  const { profiles, chats, router, notes, toolLimiter } = deps;
  // Running generations by session. Proxies (e.g. the Vercel rewrite) do not
  // always forward a client disconnect upstream, so "stop" must be explicit.
  const active = new Map<string, { userId: string; controller: AbortController; steer: { text: string } }>();
  // Every message costs provider quota, so each user gets a budget per minute.
  const messageLimiter = new RateLimiter(config.rateLimits.chatPerMinute, 60_000);
  app.addHook('onClose', async () => messageLimiter.stop());

  const personaText = (user: UserProfile, personaId: string | null): string | null => {
    if (!personaId) return '';
    const persona = user.personas?.find((entry) => entry.id === personaId);
    return persona ? persona.prompt : null;
  };

  async function streamReply(
    request: FastifyRequest,
    reply: FastifyReply,
    user: UserProfile,
    sessionId: string,
    history: ChatMessage[],
    routing: ChatRouting,
  ): Promise<void> {
    const persona = personaText(user, routing.personaId) ?? '';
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
    const agentTrace: AgentTrace = { steps: [], sources: [] };
    const orchestraTrace: NonNullable<ChatMessage['orchestra']> = { reason: '', steps: [] };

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
    active.get(sessionId)?.controller.abort();
    const steer = { text: '' };
    active.set(sessionId, { userId: user.id, controller, steer });

    const userMessage = [...history].reverse().find((message) => message.role === 'user') ?? null;
    sse.send('meta', {
      sessionId,
      userMessage,
      assistantMessageId: assistantId,
    });

    const prefs = normalizeAgent(user.agent);
    const useOrchestra = !routing.modelId && (routing.mode === 'auto' || routing.mode === undefined);
    const useAgent = Boolean(routing.agent) && !useOrchestra;
    const orchestra = useOrchestra
      ? runOrchestrator({
          router,
          catalog: MODEL_CATALOG,
          question: userMessage?.content ?? '',
          messages: buildChatMessages(history, user.stylePrompt, persona),
          tools: toolsFor('chat', prefs.tools),
          context: { userId: user.id, signal: controller.signal, notes, limiter: toolLimiter },
          signal: controller.signal,
          temperature: routing.temperature,
          maxSteps: prefs.maxSteps,
          readSteer: () => {
            const note = steer.text.trim();
            steer.text = '';
            return note;
          },
        })
      : null;
    const events = orchestra
      ? orchestra
      : useAgent
      ? runAgentLoop({
          router,
          messages: buildChatMessages(history, user.stylePrompt, persona, true),
          tools: toolsFor('chat', prefs.tools),
          context: { userId: user.id, signal: controller.signal, notes, limiter: toolLimiter },
          signal: controller.signal,
          maxSteps: prefs.maxSteps,
          temperature: routing.temperature,
          preference: routing.mode === 'model' ? 'auto' : routing.mode,
          preferredModelId: routing.modelId ?? undefined,
          purpose: 'chat',
          requireTools: true,
        })
      : router.stream({
          messages: buildChatMessages(history, user.stylePrompt, persona),
          purpose: 'chat',
          signal: controller.signal,
          temperature: routing.temperature,
          preference: routing.mode === 'model' ? 'auto' : routing.mode,
          preferredModelId: routing.modelId ?? undefined,
        });

    try {
      for await (const event of events) {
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
        } else if (event.type === 'reset') {
          content = '';
          sse.send('reset', {});
        } else if (event.type === 'plan' || event.type === 'plan_update') {
          orchestraTrace.reason = event.reason;
          orchestraTrace.steps = event.steps.map((step) => ({
            id: step.id,
            title: step.title,
            kind: step.kind,
            status: step.status,
            modelLabel: step.modelLabel,
            modelColor: step.modelColor,
          }));
          sse.send(event.type === 'plan' ? 'plan' : 'plan_update', { reason: event.reason, steps: orchestraTrace.steps });
        } else if (event.type === 'worker_start') {
          sse.send('worker', { phase: 'start', stepId: event.stepId, title: event.title, model: publicModel(event.model) });
        } else if (event.type === 'worker_delta') {
          sse.send('worker', { phase: 'delta', stepId: event.stepId, content: event.content });
        } else if (event.type === 'worker_done') {
          sse.send('worker', { phase: 'end', stepId: event.stepId, ok: event.ok, preview: event.preview });
        } else if (event.type === 'critic') {
          orchestraTrace.critic = { ok: event.ok, summary: event.summary, modelLabel: event.modelLabel };
          sse.send('critic', orchestraTrace.critic);
        } else if (event.type === 'artifact') {
          orchestraTrace.artifacts = [...(orchestraTrace.artifacts ?? []), event.artifact];
          sse.send('artifact', event.artifact);
        } else if (event.type === 'source') {
          if (!agentTrace.sources.some((item) => item.url === event.source.url)) agentTrace.sources.push(event.source);
          sse.send('source', event.source);
        } else if (event.type === 'tool_start') {
          sse.send('tool', { phase: 'start', id: event.id, name: event.name, summary: event.summary, href: event.href });
        } else if (event.type === 'tool_end') {
          const step = { id: event.id, name: event.name, summary: event.summary, ok: event.ok, preview: event.preview, href: event.href };
          agentTrace.steps.push(step);
          for (const source of event.sources) {
            if (!agentTrace.sources.some((item) => item.url === source.url)) agentTrace.sources.push(source);
          }
          sse.send('tool', { phase: 'end', ...step, sources: event.sources });
        } else if (event.type === 'done') {
          if ('modelId' in event) {
            routeModelId = event.modelId;
            routeSwitches = event.switches;
            routeUsage = event.usage;
          } else if ('artifacts' in event) {
            if (event.model) {
              currentModel = publicModel(event.model);
              routeModelId = event.model.id;
            }
            routeUsage = event.usage;
            orchestraTrace.steps = event.steps.map((step) => ({
              id: step.id,
              title: step.title,
              kind: step.kind,
              status: step.status,
              modelLabel: step.modelLabel,
              modelColor: step.modelColor,
            }));
            if (event.artifacts.length > 0) orchestraTrace.artifacts = event.artifacts;
            for (const source of event.sources) {
              if (!agentTrace.sources.some((item) => item.url === source.url)) agentTrace.sources.push(source);
            }
            if (event.text && event.text !== content) {
              const extra = event.text.startsWith(content) ? event.text.slice(content.length) : '';
              if (extra) sse.send('delta', { content: extra });
              content = event.text;
            }
          } else {
            if (event.model) {
              currentModel = publicModel(event.model);
              routeModelId = event.model.id;
            }
            routeUsage = event.usage;
            agentTrace.steps = event.steps;
            agentTrace.sources = event.sources;
            if (event.text && event.text !== content) {
              const extra = event.text.startsWith(content) ? event.text.slice(content.length) : '';
              if (extra) sse.send('delta', { content: extra });
              content = event.text;
            }
          }
        }
      }

      const trace = agentTrace.steps.length > 0 || agentTrace.sources.length > 0 ? agentTrace : undefined;
      const assistant: ChatMessage = {
        id: assistantId,
        role: 'assistant',
        content,
        createdAt: new Date().toISOString(),
        modelId: currentModel?.id,
        modelLabel: currentModel?.label,
        route: currentRoute() ?? undefined,
        agent: trace,
        orchestra: orchestraTrace.steps.length > 0 ? orchestraTrace : undefined,
      };
      await chats.appendMessage(user.id, sessionId, assistant);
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
            agent: agentTrace.steps.length > 0 || agentTrace.sources.length > 0 ? agentTrace : undefined,
          };
          await chats.appendMessage(user.id, sessionId, assistant);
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
          agent: agentTrace.steps.length > 0 || agentTrace.sources.length > 0 ? agentTrace : undefined,
        };
        await chats.appendMessage(user.id, sessionId, assistant);
        sse.send('error', { message, partial: content });
      }
    } finally {
      finished = true;
      reply.raw.off('close', onClose);
      if (active.get(sessionId)?.controller === controller) active.delete(sessionId);
      sse.close();
    }
  }

  app.post('/api/chat/sessions/:id/stop', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    const running = active.get(id);
    if (!running || running.userId !== user.id) return { stopped: false };
    running.controller.abort();
    return { stopped: true };
  });

  app.post('/api/chat/sessions/:id/steer', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    const parsed = z.object({ instruction: z.string().min(1).max(2_000) }).safeParse(request.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'Нужна короткая поправка', 'VALIDATION');
    const running = active.get(id);
    if (!running || running.userId !== user.id) return { steered: false };
    running.steer.text = parsed.data.instruction.trim();
    return { steered: true };
  });

  app.get('/api/chat/sessions', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const query = z.object({ q: z.string().max(200).optional() }).safeParse(request.query ?? {});
    if (!query.success) return sendError(reply, 400, 'Слишком длинный запрос', 'VALIDATION');
    return { sessions: await chats.list(user.id, query.data.q ?? '') };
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

  app.get('/api/chat/sessions/:id/export', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    const session = await chats.get(user.id, id);
    if (!session) return sendError(reply, 404, 'Чат не найден', 'NOT_FOUND');
    const markdown = sessionToMarkdown(session);
    reply.header('content-type', 'text/markdown; charset=utf-8');
    reply.header('content-disposition', `attachment; filename="chat.md"; filename*=UTF-8''${encodeURIComponent(`${session.title.slice(0, 60) || 'chat'}.md`)}`);
    return reply.send(markdown);
  });

  app.patch('/api/chat/sessions/:id', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    const body = patchSchema.safeParse(request.body ?? {});
    if (!body.success) return sendError(reply, 400, 'Некорректное название', 'VALIDATION');
    let routing: ChatRouting | undefined;
    if (body.data.routing) {
      const personaId = body.data.routing.personaId ?? null;
      if (personaId && !user.personas?.some((entry) => entry.id === personaId)) {
        return sendError(reply, 400, 'Такой персоны нет', 'VALIDATION');
      }
      routing = {
        mode: body.data.routing.mode,
        modelId: body.data.routing.modelId ?? null,
        temperature: body.data.routing.temperature,
        personaId,
        agent: body.data.routing.agent,
      };
    }
    const ok = await chats.patch(user.id, id, {
      title: body.data.title,
      pinned: body.data.pinned,
      routing,
    });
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

  app.post('/api/chat/sessions/:id/restore', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    const { id } = request.params as { id: string };
    const ok = await chats.restore(user.id, id);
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

    const routing = routingFrom(parsed.data, session.routing);
    if (routing.personaId && !user.personas?.some((entry) => entry.id === routing.personaId)) {
      return sendError(reply, 400, 'Такой персоны нет', 'VALIDATION');
    }
    await chats.patch(user.id, id, { routing });

    const userMessage = newChatMessage('user', parsed.data.content.trim());
    await chats.appendMessage(user.id, id, userMessage);
    const history = [...session.messages, userMessage];
    await streamReply(request, reply, user, id, history, routing);
  });

  app.post('/api/chat/sessions/:id/regenerate', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    if (!takeRateLimit(reply, messageLimiter, user.id, 'Слишком много сообщений подряд.')) return;
    const { id } = request.params as { id: string };
    const session = await chats.get(user.id, id);
    if (!session) return sendError(reply, 404, 'Чат не найден', 'NOT_FOUND');
    const messages = [...session.messages];
    if (messages.at(-1)?.role === 'assistant') messages.pop();
    if (messages.at(-1)?.role !== 'user') return sendError(reply, 400, 'Нечего повторять', 'VALIDATION');
    await chats.replaceMessages(user.id, id, messages);
    const routing = session.routing ?? routingFrom({});
    await streamReply(request, reply, user, id, messages, routing);
  });

  app.post('/api/chat/sessions/:id/messages/:messageId/edit', async (request, reply) => {
    const user = await requireUser(request, reply, profiles, config);
    if (!user) return;
    if (!takeRateLimit(reply, messageLimiter, user.id, 'Слишком много сообщений подряд.')) return;
    const { id, messageId } = request.params as { id: string; messageId: string };
    const parsed = messageSchema.safeParse(request.body ?? {});
    if (!parsed.success) return sendError(reply, 400, 'Сообщение пустое или слишком длинное', 'VALIDATION');
    const session = await chats.get(user.id, id);
    if (!session) return sendError(reply, 404, 'Чат не найден', 'NOT_FOUND');
    const index = session.messages.findIndex((message) => message.id === messageId);
    if (index < 0) return sendError(reply, 404, 'Сообщение не найдено', 'NOT_FOUND');
    if (session.messages[index]?.role !== 'user') return sendError(reply, 400, 'Можно править только свои сообщения', 'VALIDATION');
    const routing = routingFrom(parsed.data, session.routing);
    if (routing.personaId && !user.personas?.some((entry) => entry.id === routing.personaId)) {
      return sendError(reply, 400, 'Такой персоны нет', 'VALIDATION');
    }

    const content = parsed.data.content.trim();
    const userMessage = newChatMessage('user', content);
    const history = [...session.messages.slice(0, index), userMessage];
    const previousFirst = session.messages[0];
    const autoTitle = previousFirst ? titleFrom(previousFirst.content) : 'Новый чат';
    const title = index === 0 && (session.title === autoTitle || session.title === 'Новый чат') ? titleFrom(content) : undefined;
    await chats.replaceMessages(user.id, id, history, title);
    await chats.patch(user.id, id, { routing });
    await streamReply(request, reply, user, id, history, routing);
  });
}
