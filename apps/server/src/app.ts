import { existsSync } from 'node:fs';
import { join } from 'node:path';
import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { config } from './env.js';
import { MODEL_CATALOG } from './models/catalog.js';
import { ModelRuntime } from './models/runtime.js';
import { createProviders, configuredProviderIds } from './providers/index.js';
import { ModelRouter } from './routing/router.js';
import { ProfileRepository } from './repositories/profiles.js';
import { ChatRepository } from './repositories/chats.js';
import { CodeProjectRepository } from './repositories/codeProjects.js';
import { WorkspaceManager } from './code/workspace.js';
import { SandboxManager } from './code/sandbox.js';
import { CodeEventHub } from './code/events.js';
import { CodeDirector } from './code/director.js';
import { FilesystemConnector } from './mcp/filesystem.js';
import { registerAuthRoutes } from './auth/routes.js';
import { registerChatRoutes } from './chat/routes.js';
import { registerCodeRoutes } from './code/routes.js';
import { registerPreviewRoutes } from './preview/routes.js';
import { registerSettingsRoutes } from './settings/routes.js';
import { isSameOrigin } from './auth/session.js';
import { openSse } from './lib/sse.js';
import { RateLimiter, takeRateLimit } from './http/rateLimit.js';
import { NoteRepository } from './agent/notes.js';

export async function buildApp() {
  const app = Fastify({
    logger: {
      level: config.isProduction ? 'info' : 'warn',
      redact: ['req.headers.authorization', 'req.headers.cookie', 'res.headers["set-cookie"]'],
    },
    bodyLimit: 1_500_000,
    trustProxy: config.trustProxy,
  });

  await app.register(cookie);
  app.addHook('onRequest', async (request, reply) => {
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method) && request.url.startsWith('/api/')) {
      if (!isSameOrigin(request, [config.appUrl, config.webOrigin])) {
        return reply.code(403).send({ error: { code: 'BAD_ORIGIN', message: 'Запрос с другого origin отклонён' } });
      }
    }
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  });

  const providers = createProviders();
  const runtime = new ModelRuntime(MODEL_CATALOG, configuredProviderIds(providers), join(config.dataDir, 'model-runtime.json'));
  await runtime.init();
  const router = new ModelRouter(MODEL_CATALOG, providers, runtime);

  const profiles = new ProfileRepository(config.dataDir);
  const chats = new ChatRepository(config.dataDir);
  const codeRepo = new CodeProjectRepository(config.dataDir);
  const notes = new NoteRepository(config.dataDir);
  await Promise.all([profiles.init(), chats.init(), codeRepo.init(), notes.init()]);
  const toolLimiter = new RateLimiter(config.rateLimits.toolsPerMinute, 60_000);

  const workspace = new WorkspaceManager(config.dataDir);
  await workspace.init();
  const sandbox = new SandboxManager({
    mode: config.sandbox.mode,
    idleTimeoutMs: config.sandbox.idleTimeoutMs,
    repoRoot: config.repoRoot,
    dataDir: config.dataDir,
    workspace,
  });
  await sandbox.init();
  const hub = new CodeEventHub();
  const director = new CodeDirector({ repo: codeRepo, router, workspace, sandbox, hub, notes, toolLimiter, profiles });
  const filesystem = new FilesystemConnector(config.dataDir);

  registerAuthRoutes(app, profiles);
  registerChatRoutes(app, { profiles, chats, router, notes, toolLimiter });
  registerCodeRoutes(app, { profiles, codeRepo, director, hub, sandbox, workspace });
  registerPreviewRoutes(app, { profiles, codeRepo, workspace, sandbox, hub });
  registerSettingsRoutes(app, { profiles, router, sandbox, filesystem });

  // Public and unauthenticated, so limited per client IP and kept minimal:
  // it only says whether the API is up and whether any model can answer.
  // Details (env, sandbox, auth setup) are not exposed to anonymous visitors.
  const healthLimiter = new RateLimiter(config.rateLimits.healthPerMinute, 60_000);
  app.addHook('onClose', async () => {
    healthLimiter.stop();
    toolLimiter.stop();
  });

  app.get('/api/health', async (request, reply) => {
    if (!takeRateLimit(reply, healthLimiter, `ip:${request.ip}`, 'Слишком много запросов.')) return;
    return {
      ok: true,
      // false means chat/Code Mode will answer with an explicit "no models" error.
      modelsReady: router.configuredCount() > 0 || config.mockProvider,
    };
  });

  // Unauthenticated streaming probe: verifies that proxies in front of the API
  // (Vercel rewrite, host edge) pass SSE through without buffering. Bounded:
  // five ticks, one per second, then the stream closes.
  app.get('/api/health/stream', async (request, reply) => {
    if (!takeRateLimit(reply, healthLimiter, `ip:${request.ip}`, 'Слишком много запросов.')) return;
    const stream = openSse(reply);
    for (let tick = 1; tick <= 5 && !stream.closed; tick += 1) {
      stream.send('tick', { tick, at: Date.now() });
      if (tick < 5) await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
    stream.close();
  });

  if (config.serveWeb && existsSync(config.webDist)) {
    await app.register(fastifyStatic, { root: config.webDist, prefix: '/' });
  }

  app.setNotFoundHandler((request, reply) => {
    if (request.url.startsWith('/api/')) {
      return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'Маршрут не найден' } });
    }
    if (config.serveWeb && existsSync(join(config.webDist, 'index.html'))) {
      return reply.sendFile('index.html');
    }
    return reply
      .type('text/html; charset=utf-8')
      .send(
        '<!doctype html><meta charset="utf-8"><title>ModelHive API</title><body style="font-family:system-ui;background:#090b0a;color:#eaf3e6;padding:48px"><h1>ModelHive API работает</h1><p>Frontend в dev-режиме: <a style="color:#c8ff4d" href="http://localhost:5173">http://localhost:5173</a></p></body>',
      );
  });

  app.setErrorHandler((error: unknown, request, reply) => {
    request.log.error({ err: error }, 'request failed');
    if (reply.sent) return;
    const value = (error ?? {}) as { statusCode?: number; code?: string; message?: string };
    const status = typeof value.statusCode === 'number' && value.statusCode >= 400 ? value.statusCode : 500;
    const message = status >= 500 ? 'Внутренняя ошибка сервера' : value.message ?? 'Ошибка запроса';
    reply.code(status).send({ error: { code: value.code ?? 'SERVER_ERROR', message } });
  });

  app.addHook('onClose', async () => {
    director.shutdown();
    await sandbox.shutdown();
    await runtime.flush();
  });

  return { app, deps: { router, runtime, sandbox, director, repo: codeRepo } };
}
