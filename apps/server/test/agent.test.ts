import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { evaluateMath } from '../src/agent/math.js';
import { convertUnits, describeToolCall, executeTool, toolsFor, type ToolContext } from '../src/agent/registry.js';
import { parseDuckDuckGoHtml, parseDuckDuckGoLite } from '../src/agent/html.js';
import { searchWeb } from '../src/agent/search.js';
import { guardedFetch, ipIsBlocked, SsrfError } from '../src/agent/ssrf.js';
import { runSandboxedJavaScript } from '../src/agent/sandbox.js';
import { NoteRepository } from '../src/agent/notes.js';
import { runAgentLoop } from '../src/agent/loop.js';
import { RateLimiter } from '../src/http/rateLimit.js';
import { ModelRuntime } from '../src/models/runtime.js';
import { ModelRouter } from '../src/routing/router.js';
import { ProviderError } from '../src/providers/errors.js';
import type { LlmRequest, ModelProvider } from '../src/providers/types.js';
import type { LlmToolCall, ModelDefinition, ProviderStreamEvent } from '../src/types.js';

const signal = new AbortController().signal;

describe('calculator', () => {
  it('respects precedence and refuses anything that is not math', () => {
    expect(evaluateMath('2+2*3')).toBe(8);
    expect(evaluateMath('(2+2)*3')).toBe(12);
    expect(evaluateMath('sqrt(16)')).toBe(4);
    expect(evaluateMath('2^3')).toBe(8);
    expect(evaluateMath('-3+5')).toBe(2);
    expect(evaluateMath('min(3, 1, 2)')).toBe(1);
    expect(evaluateMath('pi')).toBeCloseTo(Math.PI);
    expect(() => evaluateMath('1/0')).toThrow(/ноль/);
    expect(() => evaluateMath('process.exit(1)')).toThrow(/Неизвестн/);
    expect(() => evaluateMath('eval(1)')).toThrow(/Неизвестн/);
  });
});

describe('units', () => {
  it('converts length, mass and temperature locally', () => {
    expect(convertUnits(1, 'km', 'm')).toContain('1000');
    expect(convertUnits(1, 'kg', 'g')).toContain('1000');
    expect(convertUnits(0, 'c', 'f')).toContain('32');
    expect(() => convertUnits(1, 'kg', 'm')).toThrow(/разной/);
  });
});

describe('address guard', () => {
  it('blocks private, loopback, link-local and metadata addresses', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.4', '172.16.0.1', '169.254.169.254', '0.0.0.0', '::1', 'fc00::1', 'fe80::1']) {
      expect(ipIsBlocked(ip), ip).toBe(true);
    }
    expect(ipIsBlocked('::ffff:127.0.0.1')).toBe(true);
    expect(ipIsBlocked('2002:7f00:1::1')).toBe(true);
    expect(ipIsBlocked('8.8.8.8')).toBe(false);
  });

  it('refuses a redirect onto loopback and does not request it', async () => {
    const calls: string[] = [];
    const fetchImpl: typeof fetch = async (input) => {
      calls.push(String(input));
      return new Response('', { status: 302, headers: { location: 'http://127.0.0.1/secret' } });
    };
    await expect(
      guardedFetch('http://example.com/start', {
        signal,
        fetchImpl,
        lookup: async () => [{ address: '93.184.216.34', family: 4 }],
      }),
    ).rejects.toBeInstanceOf(SsrfError);
    expect(calls).toEqual(['http://example.com/start']);
  });

  it('blocks literal private hosts before any request', async () => {
    let called = false;
    const fetchImpl: typeof fetch = async () => {
      called = true;
      return new Response('no');
    };
    await expect(guardedFetch('http://127.0.0.1/latest/meta-data', { signal, fetchImpl })).rejects.toBeInstanceOf(SsrfError);
    await expect(guardedFetch('http://169.254.169.254/', { signal, fetchImpl })).rejects.toBeInstanceOf(SsrfError);
    await expect(guardedFetch('file:///etc/passwd', { signal, fetchImpl })).rejects.toBeInstanceOf(SsrfError);
    await expect(guardedFetch('http://metadata.google.internal/', { signal, fetchImpl })).rejects.toBeInstanceOf(SsrfError);
    expect(called).toBe(false);
  });
});

describe('web search fallback', () => {
  it('parses DuckDuckGo HTML and uses it when no keys are set', async () => {
    const html = `<div class="result"><a class="result__a" href="https://duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fdocs&rut=1">Docs</a><a class="result__snippet">How it works</a></div>`;
    expect(parseDuckDuckGoHtml(html)[0]).toMatchObject({ title: 'Docs', url: 'https://example.com/docs' });
    const lite = `<a class="result-link" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Flite">Lite</a>`;
    expect(parseDuckDuckGoLite(lite)[0]?.url).toBe('https://example.com/lite');
    const fetchImpl: typeof fetch = async () => new Response(html, { status: 200, headers: { 'content-type': 'text/html' } });
    const found = await searchWeb('example docs', {
      signal,
      tavilyKey: '',
      braveKey: '',
      fetchImpl,
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    expect(found.provider).toBe('duckduckgo');
    expect(found.hits[0]?.url).toBe('https://example.com/docs');
  });

  it('prefers Tavily and falls through to Brave when Tavily fails', async () => {
    const fetchImpl: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes('tavily')) return new Response('no', { status: 500 });
      return new Response(JSON.stringify({ web: { results: [{ title: 'Brave hit', url: 'https://example.com/b', description: 'from brave' }] } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const found = await searchWeb('query', {
      signal,
      tavilyKey: 'tavily-test',
      braveKey: 'brave-test',
      fetchImpl,
      lookup: async () => [{ address: '93.184.216.34', family: 4 }],
    });
    expect(found.provider).toBe('brave');
    expect(found.hits[0]?.title).toBe('Brave hit');
  });
});

describe('javascript sandbox', () => {
  it('runs arithmetic and cannot see the host', async () => {
    const ok = await runSandboxedJavaScript('1 + 41', { signal });
    expect(ok.ok).toBe(true);
    expect(ok.output).toContain('42');
    const leaked = await runSandboxedJavaScript('process.version', { signal });
    expect(leaked.ok).toBe(false);
    const required = await runSandboxedJavaScript('require("fs")', { signal });
    expect(required.ok).toBe(false);
  });

  it('stops an infinite loop', async () => {
    const stalled = await runSandboxedJavaScript('while (true) {}', { signal, timeoutMs: 300 });
    expect(stalled.ok).toBe(false);
    expect(stalled.output).toMatch(/прерван|interrupted/i);
  }, 15_000);
});

describe('notes and tool phrases', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-notes-'));
  const notes = new NoteRepository(dir);
  const ctx: ToolContext = {
    userId: 'user-a',
    signal,
    notes,
    limiter: new RateLimiter(0, 60_000),
  };

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('saves and finds a note for one user only', async () => {
    await notes.init();
    const saved = await executeTool('save_note', { text: 'любимый цвет — зелёный' }, toolsFor('chat', {}), ctx);
    expect(saved.ok).toBe(true);
    const found = await executeTool('search_notes', { query: 'зелёный' }, toolsFor('chat', {}), ctx);
    expect(found.content).toContain('зелёный');
    const other = await notes.search('user-b', 'зелёный');
    expect(other).toEqual([]);
  });

  it('describes the steps a person sees', () => {
    expect(describeToolCall('web_search', { query: 'погода в Казани' }).summary).toBe('ищет в интернете: погода в Казани');
    expect(describeToolCall('fetch_url', { url: 'https://example.com/a' })).toEqual({
      summary: 'читает страницу',
      href: 'https://example.com/a',
    });
    expect(describeToolCall('run_code', { code: '1' }).summary).toBe('запускает код');
  });
});

function definition(id: string, tools: boolean, score: number): ModelDefinition {
  return {
    id,
    label: id,
    provider: 'mock',
    upstreamModel: id,
    description: id,
    contextWindow: 8_000,
    maxOutput: 1_000,
    tags: ['chat'],
    scores: { code: score, chat: score, reasoning: score, long_context: score, translation: score },
    speed: 10,
    limits: { rpm: 50, rpd: 500 },
    color: '#fff',
    free: true,
    tools,
  };
}

class ScriptedProvider implements ModelProvider {
  readonly id = 'mock' as const;
  readonly label = 'script';
  readonly configured = true;
  constructor(private readonly respond: (request: LlmRequest) => { text?: string; calls?: LlmToolCall[]; fail?: boolean }) {}

  async *stream(request: LlmRequest): AsyncGenerator<ProviderStreamEvent> {
    const turn = this.respond(request);
    if (turn.fail) throw new ProviderError({ message: 'модель отклонила инструменты', status: 400, retryable: true });
    if (turn.text) yield { type: 'delta', content: turn.text };
    for (const [index, call] of (turn.calls ?? []).entries()) {
      yield { type: 'tool_delta', tool: { index, id: call.id, name: call.name, arguments: '' } };
      yield { type: 'tool_delta', tool: { index, arguments: call.arguments } };
    }
    yield { type: 'finish', finishReason: turn.calls?.length ? 'tool_calls' : 'stop' };
  }
}

describe('agent loop', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-agent-'));

  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function routerFor(provider: ModelProvider, models: ModelDefinition[]) {
    const runtime = new ModelRuntime(models, new Set(['mock']), join(dir, `${models.map((model) => model.id).join('-')}.json`));
    await runtime.init();
    return new ModelRouter(models, new Map([['mock', provider]]), runtime);
  }

  it('routes only to models that can call tools', async () => {
    const provider = new ScriptedProvider(() => ({ text: 'ok' }));
    const router = await routerFor(provider, [definition('plain', false, 100), definition('tools', true, 10)]);
    expect(router.selectModel('chat', { requireTools: true })?.model.id).toBe('tools');
    expect(router.selectModel('chat')?.model.id).toBe('plain');
  });

  it('runs a tool, then takes the model answer, and falls back when a model fails', async () => {
    let turns = 0;
    const provider = new ScriptedProvider((request) => {
      if (request.model.id === 'flaky') return { fail: true };
      turns += 1;
      if (turns === 1) {
        return { calls: [{ id: 'call_1', name: 'calculator', arguments: JSON.stringify({ expression: '2+2*3' }) }] };
      }
      return { text: 'Получилось 8.' };
    });
    const notes = new NoteRepository(join(dir, 'notes'));
    await notes.init();
    const router = await routerFor(provider, [definition('flaky', true, 80), definition('steady', true, 70)]);
    const events = [];
    for await (const event of runAgentLoop({
      router,
      messages: [{ role: 'user', content: 'посчитай' }],
      tools: toolsFor('chat', { calculator: true }),
      context: { userId: 'u', signal, notes, limiter: new RateLimiter(0, 60_000) },
      signal,
      maxSteps: 4,
      timeBudgetMs: 10_000,
      preferredModelId: 'flaky',
    })) {
      events.push(event);
    }
    const done = events.find((event) => event.type === 'done');
    expect(done && done.type === 'done' ? done.text : '').toContain('8');
    expect(events.some((event) => event.type === 'warning')).toBe(true);
    expect(events.some((event) => event.type === 'tool_start' && event.summary === 'считает: 2+2*3')).toBe(true);
    expect(events.some((event) => event.type === 'tool_end' && event.ok)).toBe(true);
  });

  it('stops when the step cap is reached', async () => {
    const provider = new ScriptedProvider(() => ({
      calls: [{ id: 'call_loop', name: 'calculator', arguments: JSON.stringify({ expression: '1+1' }) }],
    }));
    const notes = new NoteRepository(join(dir, 'notes-cap'));
    await notes.init();
    const router = await routerFor(provider, [definition('steady', true, 50)]);
    let ends = 0;
    let finalText = '';
    for await (const event of runAgentLoop({
      router,
      messages: [{ role: 'user', content: 'крути' }],
      tools: toolsFor('chat', {}),
      context: { userId: 'u', signal, notes, limiter: new RateLimiter(0, 60_000) },
      signal,
      maxSteps: 2,
      timeBudgetMs: 10_000,
    })) {
      if (event.type === 'tool_end') ends += 1;
      if (event.type === 'done') finalText = event.text;
    }
    expect(ends).toBe(2);
    expect(finalText).toMatch(/лимит шагов/);
  });
});
