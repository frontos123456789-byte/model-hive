import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChatRepository, newChatMessage, sessionToMarkdown } from '../src/repositories/chats.js';
import { ProfileRepository } from '../src/repositories/profiles.js';
import { preferenceBoost } from '../src/routing/router.js';
import { buildZip } from '../src/code/zip.js';

describe('preference ranking', () => {
  const model = {
    scores: { code: 10, chat: 20, reasoning: 30, long_context: 5, translation: 8 },
    speed: 40,
  };

  it('leaves auto unboosted and weights the requested trait', () => {
    expect(preferenceBoost(model, 'auto')).toBe(0);
    expect(preferenceBoost(model, 'fast')).toBe(160);
    expect(preferenceBoost(model, 'smart')).toBe(120);
    expect(preferenceBoost(model, 'code')).toBe(40);
  });
});

describe('zip archive', () => {
  it('stores a text file that round-trips out of the local header', () => {
    const zip = buildZip([{ name: 'index.html', data: '<h1>Привет</h1>' }]);
    expect(zip.subarray(0, 4).toString('hex')).toBe('504b0304');
    const text = zip.toString('utf8');
    expect(text).toContain('index.html');
    expect(text).toContain('<h1>Привет</h1>');
  });
});

describe('chat repository', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-chats-'));
  const chats = new ChatRepository(dir);

  beforeAll(async () => {
    await chats.init();
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('searches message bodies, pins to the top, and restores a soft delete', async () => {
    const session = await chats.create('user-1', 'Заметки');
    await chats.appendMessage('user-1', session.id, newChatMessage('user', 'Где лежит секретный маяк?'));
    await chats.appendMessage('user-1', session.id, newChatMessage('assistant', 'Маяк стоит на северной косе.'));
    const other = await chats.create('user-1', 'Пустой');
    await chats.patch('user-1', other.id, { pinned: true });

    const found = await chats.list('user-1', 'северной косе');
    expect(found.map((item) => item.id)).toContain(session.id);
    expect(found.find((item) => item.id === session.id)?.lastSnippet).toMatch(/северной косе/);

    const ordered = await chats.list('user-1');
    expect(ordered[0]?.id).toBe(other.id);
    expect(ordered[0]?.pinned).toBe(true);

    expect(await chats.delete('user-1', session.id)).toBe(true);
    expect(await chats.get('user-1', session.id)).toBeNull();
    expect(await chats.restore('user-1', session.id)).toBe(true);
    expect((await chats.get('user-1', session.id))?.messages).toHaveLength(2);

    const markdown = sessionToMarkdown((await chats.get('user-1', session.id))!);
    expect(markdown).toContain('# Где лежит секретный маяк?');
    expect(markdown).toContain('северной косе');
  });

  it('truncates history from an edited user message', async () => {
    const session = await chats.create('user-2');
    const first = newChatMessage('user', 'первый');
    const answer = newChatMessage('assistant', 'ответ');
    const second = newChatMessage('user', 'второй');
    await chats.appendMessage('user-2', session.id, first);
    await chats.appendMessage('user-2', session.id, answer);
    await chats.appendMessage('user-2', session.id, second);
    const replacement = newChatMessage('user', 'исправленный первый');
    const updated = await chats.replaceMessages('user-2', session.id, [replacement], 'исправленный первый');
    expect(updated?.messages.map((message) => message.content)).toEqual(['исправленный первый']);
    expect(updated?.title).toBe('исправленный первый');
  });
});

describe('personas on the profile', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-profiles-'));
  const profiles = new ProfileRepository(dir);

  beforeAll(async () => {
    await profiles.init();
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('creates, updates and deletes a saved system prompt', async () => {
    const user = await profiles.createDevUser();
    expect(user.theme).toBe('system');
    expect(user.personas).toEqual([]);
    const created = await profiles.addPersona(user.id, { name: 'Редактор', prompt: 'Пиши коротко.' });
    const persona = created.personas[0];
    expect(persona?.name).toBe('Редактор');
    const updated = await profiles.updatePersona(user.id, persona!.id, { name: 'Редактор', prompt: 'Пиши ещё короче.' });
    expect(updated.personas[0]?.prompt).toBe('Пиши ещё короче.');
    const removed = await profiles.deletePersona(user.id, persona!.id);
    expect(removed.personas).toEqual([]);
  });
});

const ORIGIN = 'http://localhost:8787';
const dataDir = mkdtempSync(join(tmpdir(), 'mh-ux-http-'));
type App = Awaited<ReturnType<typeof import('../src/app.js').buildApp>>['app'];
let app: App;

function cookieFrom(response: { headers: Record<string, unknown> }): string {
  const raw = response.headers['set-cookie'];
  const list = Array.isArray(raw) ? raw : raw ? [String(raw)] : [];
  const session = list.find((value) => String(value).startsWith('mh_session='));
  return session ? String(session).split(';')[0]! : '';
}

beforeAll(async () => {
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATA_DIR: dataDir,
    DEV_AUTH: 'true',
    MOCK_PROVIDER: 'true',
    SANDBOX_MODE: 'off',
    APP_URL: ORIGIN,
    WEB_ORIGIN: 'http://localhost:5173',
    RATE_LIMIT_CHAT_PER_MIN: '30',
    RATE_LIMIT_CODE_PER_HOUR: '8',
  });
  const { buildApp } = await import('../src/app.js');
  ({ app } = await buildApp());
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  rmSync(dataDir, { recursive: true, force: true });
});

async function devLogin(): Promise<string> {
  const response = await app.inject({ method: 'POST', url: '/api/auth/dev', headers: { origin: ORIGIN } });
  expect(response.statusCode).toBe(200);
  return cookieFrom(response);
}

describe('new chat and code endpoints', () => {
  it('rejects anonymous access', async () => {
    for (const [method, url] of [
      ['GET', '/api/chat/sessions/x/export'],
      ['POST', '/api/chat/sessions/x/restore'],
      ['POST', '/api/chat/sessions/x/regenerate'],
      ['GET', '/api/code/projects/x/archive'],
      ['POST', '/api/profile/personas'],
    ] as const) {
      const response = await app.inject({ method, url, headers: { origin: ORIGIN }, payload: method === 'GET' ? undefined : {} });
      expect(response.statusCode, `${method} ${url}`).toBe(401);
    }
  });

  it('stores a persona and exposes it on the profile', async () => {
    const cookie = await devLogin();
    const headers = { cookie, origin: ORIGIN };
    const created = await app.inject({
      method: 'POST',
      url: '/api/profile/personas',
      headers,
      payload: { name: 'Кратко', prompt: 'Отвечай в трёх пунктах.' },
    });
    expect(created.statusCode).toBe(201);
    const personaId = created.json().user.personas[0].id as string;
    const patched = await app.inject({
      method: 'PATCH',
      url: `/api/profile/personas/${personaId}`,
      headers,
      payload: { name: 'Кратко', prompt: 'Отвечай одним абзацем.' },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json().user.personas[0].prompt).toBe('Отвечай одним абзацем.');
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie } });
    expect(me.json().user.personas).toHaveLength(1);
    const removed = await app.inject({ method: 'DELETE', url: `/api/profile/personas/${personaId}`, headers });
    expect(removed.statusCode).toBe(200);
    expect(removed.json().user.personas).toEqual([]);
  });

  it('rejects an unknown preference before calling a model', async () => {
    const cookie = await devLogin();
    const headers = { cookie, origin: ORIGIN };
    const created = await app.inject({ method: 'POST', url: '/api/chat/sessions', headers, payload: {} });
    const id = created.json().session.id as string;
    const response = await app.inject({
      method: 'POST',
      url: `/api/chat/sessions/${id}/messages`,
      headers,
      payload: { content: 'привет', preference: 'turbo' },
    });
    expect(response.statusCode).toBe(400);
  });

  it('pins, searches, exports and restores a chat over HTTP', async () => {
    const cookie = await devLogin();
    const headers = { cookie, origin: ORIGIN };
    const created = await app.inject({ method: 'POST', url: '/api/chat/sessions', headers, payload: { title: 'Про маяк' } });
    const id = created.json().session.id as string;
    const pinned = await app.inject({ method: 'PATCH', url: `/api/chat/sessions/${id}`, headers, payload: { pinned: true } });
    expect(pinned.statusCode).toBe(200);
    const listed = await app.inject({ method: 'GET', url: '/api/chat/sessions?q=' + encodeURIComponent('маяк'), headers: { cookie } });
    expect(listed.statusCode).toBe(200);
    expect(listed.json().sessions.some((session: { id: string; pinned: boolean }) => session.id === id && session.pinned)).toBe(true);
    const exported = await app.inject({ method: 'GET', url: `/api/chat/sessions/${id}/export`, headers: { cookie } });
    expect(exported.statusCode).toBe(200);
    expect(exported.headers['content-type']).toMatch(/markdown/);
    expect(exported.body).toContain('# Про маяк');
    const removed = await app.inject({ method: 'DELETE', url: `/api/chat/sessions/${id}`, headers });
    expect(removed.statusCode).toBe(200);
    const missing = await app.inject({ method: 'GET', url: `/api/chat/sessions/${id}`, headers: { cookie } });
    expect(missing.statusCode).toBe(404);
    const restored = await app.inject({ method: 'POST', url: `/api/chat/sessions/${id}/restore`, headers, payload: {} });
    expect(restored.statusCode).toBe(200);
    const back = await app.inject({ method: 'GET', url: `/api/chat/sessions/${id}`, headers: { cookie } });
    expect(back.statusCode).toBe(200);
  });

  it('falls back when the requested model id does not exist and can regenerate', async () => {
    const cookie = await devLogin();
    const headers = { cookie, origin: ORIGIN };
    const created = await app.inject({ method: 'POST', url: '/api/chat/sessions', headers, payload: {} });
    const id = created.json().session.id as string;
    const sent = await app.inject({
      method: 'POST',
      url: `/api/chat/sessions/${id}/messages`,
      headers,
      payload: { content: 'Проверь запасной маршрут', modelId: 'missing-model', preference: 'fast', temperature: 0.2 },
    });
    expect(sent.statusCode).toBe(200);
    expect(sent.body).toContain('event: done');
    const loaded = await app.inject({ method: 'GET', url: `/api/chat/sessions/${id}`, headers: { cookie } });
    const session = loaded.json().session as { routing: { mode: string; modelId: string | null }; messages: { id: string; role: string }[] };
    expect(session.routing.mode).toBe('model');
    expect(session.routing.modelId).toBe('missing-model');
    expect(session.messages.some((message) => message.role === 'assistant')).toBe(true);
    const userMessage = session.messages.find((message) => message.role === 'user');
    const again = await app.inject({ method: 'POST', url: `/api/chat/sessions/${id}/regenerate`, headers, payload: {} });
    expect(again.statusCode).toBe(200);
    expect(again.body).toContain('event: done');
    const edited = await app.inject({
      method: 'POST',
      url: `/api/chat/sessions/${id}/messages/${userMessage!.id}/edit`,
      headers,
      payload: { content: 'Только эта реплика должна остаться' },
    });
    expect(edited.statusCode).toBe(200);
    const after = await app.inject({ method: 'GET', url: `/api/chat/sessions/${id}`, headers: { cookie } });
    const contents = (after.json().session.messages as { role: string; content: string }[]).map((message) => message.content);
    expect(contents[0]).toBe('Только эта реплика должна остаться');
    expect(contents.some((content) => content.includes('Проверь запасной маршрут'))).toBe(false);
  }, 30_000);

  it('answers in agent mode and saves tool settings', async () => {
    const cookie = await devLogin();
    const headers = { cookie, origin: ORIGIN };
    const tools = await app.inject({ method: 'GET', url: '/api/agent/tools', headers: { cookie } });
    expect(tools.statusCode).toBe(200);
    expect(tools.json().tools.some((tool: { name: string }) => tool.name === 'web_search')).toBe(true);
    const saved = await app.inject({
      method: 'PATCH',
      url: '/api/profile',
      headers,
      payload: { agent: { ...tools.json().agent, maxSteps: 8, tools: { ...tools.json().agent.tools, run_code: false } } },
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().user.agent.maxSteps).toBe(8);
    expect(saved.json().user.agent.tools.run_code).toBe(false);
    const created = await app.inject({ method: 'POST', url: '/api/chat/sessions', headers, payload: {} });
    const id = created.json().session.id as string;
    const sent = await app.inject({
      method: 'POST',
      url: `/api/chat/sessions/${id}/messages`,
      headers,
      payload: { content: 'Привет, агент', agent: true },
    });
    expect(sent.statusCode).toBe(200);
    expect(sent.body).toContain('event: done');
    expect(sent.body).toContain('demo-провайдером');
    const loaded = await app.inject({ method: 'GET', url: `/api/chat/sessions/${id}`, headers: { cookie } });
    expect(loaded.json().session.routing.agent).toBe(true);
  }, 20_000);

  it('refuses a code archive and follow-up for a missing project', async () => {
    const cookie = await devLogin();
    const headers = { cookie, origin: ORIGIN };
    const archive = await app.inject({ method: 'GET', url: '/api/code/projects/missing/archive', headers: { cookie } });
    expect(archive.statusCode).toBe(404);
    const follow = await app.inject({
      method: 'POST',
      url: '/api/code/projects/missing/followup',
      headers,
      payload: { instruction: 'сделай кнопку крупнее' },
    });
    expect(follow.statusCode).toBe(404);
    const empty = await app.inject({
      method: 'POST',
      url: '/api/code/projects/missing/followup',
      headers,
      payload: { instruction: '' },
    });
    expect(empty.statusCode).toBe(400);
  });
});
