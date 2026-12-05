import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { humanizeProviderError, isTransientStatus, parseProviderErrorBody, ProviderError } from '../src/providers/errors.js';
import { backoffDelay, ModelRouter, type RouteEvent } from '../src/routing/router.js';
import { ModelRuntime } from '../src/models/runtime.js';
import type { LlmRequest, ModelProvider } from '../src/providers/types.js';
import type { ModelDefinition, ProviderStreamEvent } from '../src/types.js';

describe('provider error parsing', () => {
  it('reads OpenAI, Google (array) and OpenRouter upstream shapes', () => {
    expect(parseProviderErrorBody('{"error":{"message":"Rate limit reached","code":"rate_limit_exceeded"}}')).toEqual({
      message: 'Rate limit reached',
      code: 'rate_limit_exceeded',
    });
    expect(
      parseProviderErrorBody('[{"error":{"code":503,"message":"The model is overloaded. Please try again later.","status":"UNAVAILABLE"}}]'),
    ).toEqual({ message: 'The model is overloaded. Please try again later.', code: 'UNAVAILABLE' });
    const openRouter = JSON.stringify({
      error: { message: 'Provider returned error', code: 503, metadata: { raw: '{"error":{"message":"overloaded","status":"UNAVAILABLE"}}' } },
    });
    expect(parseProviderErrorBody(openRouter)).toEqual({ message: 'overloaded', code: 'UNAVAILABLE' });
    expect(parseProviderErrorBody('<html>Bad gateway</html>').message).toBe('<html>Bad gateway</html>');
  });

  it('turns status and body into a short Russian explanation', () => {
    const unavailable = humanizeProviderError(503, '{"error":{"status":"UNAVAILABLE","message":"overloaded"}}', 'Gemini');
    expect(unavailable.message).toBe('Gemini: модель временно перегружена (503 UNAVAILABLE) (overloaded)');
    expect(unavailable.code).toBe('UNAVAILABLE');
    expect(humanizeProviderError(429, '', 'Groq').message).toMatch(/слишком много запросов/);
    expect(humanizeProviderError(401, '{"error":{"message":"bad key"}}', 'X').message).toMatch(/ключ API не принят/);
    expect(humanizeProviderError(402, '', 'X').message).toMatch(/баланс/);
  });

  it('knows which statuses are transient', () => {
    expect([429, 503, 502, 504, 408].every(isTransientStatus)).toBe(true);
    expect([400, 401, 402, 404, 500].some(isTransientStatus)).toBe(false);
  });

  it('backs off 1s, 2s, 4s, honours Retry-After, and gives up on long waits', () => {
    expect([1, 2, 3].map((tryNo) => backoffDelay(tryNo, null))).toEqual([1_000, 2_000, 4_000]);
    expect(backoffDelay(1, 3_500)).toBe(3_500);
    expect(backoffDelay(1, 60_000)).toBeNull();
  });
});

function definition(id: string, score: number): ModelDefinition {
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
    tools: true,
  };
}

/** Fails `failures` times per model with the given status, then answers. */
class FlakyProvider implements ModelProvider {
  readonly id = 'mock' as const;
  readonly label = 'flaky';
  readonly configured = true;
  readonly calls: string[] = [];
  private readonly seen = new Map<string, number>();
  constructor(private readonly failures: Record<string, { times: number; status: number }>) {}

  async *stream(request: LlmRequest): AsyncGenerator<ProviderStreamEvent> {
    const id = request.model.id;
    this.calls.push(id);
    const count = (this.seen.get(id) ?? 0) + 1;
    this.seen.set(id, count);
    const plan = this.failures[id];
    if (plan && count <= plan.times) {
      throw new ProviderError({ message: `${id}: HTTP ${plan.status}`, status: plan.status, retryable: plan.status !== 400 });
    }
    yield { type: 'delta', content: `ответ от ${id}` };
    yield { type: 'finish', finishReason: 'stop' };
  }
}

describe('router retries a transient error on the same model', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mh-retry-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  async function run(provider: FlakyProvider, models: ModelDefinition[]) {
    const runtime = new ModelRuntime(models, new Set(['mock']), join(dir, `${Math.random()}.json`));
    await runtime.init();
    const router = new ModelRouter(models, new Map([['mock', provider]]), runtime);
    const events: RouteEvent[] = [];
    for await (const event of router.stream({
      messages: [{ role: 'user', content: 'привет' }],
      purpose: 'chat',
      signal: new AbortController().signal,
    })) {
      events.push(event);
    }
    return events;
  }

  it('retries 503 twice with growing delays, then succeeds on the same model', async () => {
    const provider = new FlakyProvider({ main: { times: 2, status: 503 } });
    const events = await run(provider, [definition('main', 100), definition('backup', 10)]);
    const retries = events.filter((event) => event.type === 'retry');
    expect(retries.map((event) => (event.type === 'retry' ? [event.attempt, event.delayMs] : null))).toEqual([
      [2, 1_000],
      [3, 2_000],
    ]);
    expect(provider.calls).toEqual(['main', 'main', 'main']);
    const done = events.find((event) => event.type === 'done');
    expect(done?.type === 'done' && done.modelId).toBe('main');
  }, 15_000);

  it('does not retry a 400 and falls back to the next model at once', async () => {
    const provider = new FlakyProvider({ main: { times: 5, status: 400 } });
    const events = await run(provider, [definition('main', 100), definition('backup', 10)]);
    expect(events.some((event) => event.type === 'retry')).toBe(false);
    expect(provider.calls).toEqual(['main', 'backup']);
  });

  it('after three failed tries on one model it falls back', async () => {
    const provider = new FlakyProvider({ main: { times: 9, status: 429 } });
    const events = await run(provider, [definition('main', 100), definition('backup', 10)]);
    expect(events.filter((event) => event.type === 'retry')).toHaveLength(2);
    expect(provider.calls).toEqual(['main', 'main', 'main', 'backup']);
  }, 15_000);
});
