import { describe, expect, it } from 'vitest';
import { MODEL_CATALOG } from '../src/models/catalog.js';
import { missingProfiles } from '../src/models/capabilities.js';
import { parsePlan, stepGroups } from '../src/orchestrator/plan.js';
import { chooseModel, scoreCandidate, toCandidate, type LearnedStats } from '../src/orchestrator/select.js';
import { fallbackPlan } from '../src/orchestrator/run.js';
import type { ModelDefinition, ModelPublic } from '../src/types.js';

function live(model: ModelDefinition, health: ModelPublic['health'] = 'ready'): ModelPublic {
  return {
    ...model,
    providerConfigured: true,
    quota: {
      minuteUsed: 0,
      minuteLimit: 10,
      minuteResetsAt: new Date().toISOString(),
      dayUsed: 0,
      dayLimit: 10,
      dayResetsAt: new Date().toISOString(),
    },
    health,
    cooldownUntil: null,
    lastError: null,
    lastUsedAt: null,
  };
}

describe('capability profiles', () => {
  it('covers every model in the catalog', () => {
    expect(missingProfiles(MODEL_CATALOG.map((model) => model.id))).toEqual([]);
  });
});

describe('planner JSON', () => {
  const allowed = new Set(['fast', 'smart', 'critic']);

  it('keeps a direct answer as one step', () => {
    const parsed = parsePlan(
      '```json\n{"strategy":"direct","reason":"коротко","steps":[{"id":"a","title":"Ответить","kind":"answer","modelId":"fast","brief":"ответь","needsTools":false},{"id":"b","title":"Лишнее","kind":"research","brief":"ещё"}]}\n```',
      allowed,
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.plan.strategy).toBe('direct');
    expect(parsed.plan.steps).toHaveLength(1);
    expect(parsed.plan.steps[0]?.modelId).toBe('fast');
  });

  it('drops unknown models and caps workers at six', () => {
    const steps = Array.from({ length: 8 }, (_, index) => ({
      id: `s${index}`,
      title: `Шаг ${index}`,
      kind: 'research',
      modelId: index === 0 ? 'missing' : 'smart',
      parallelGroup: 'g',
      brief: 'смотри',
      needsTools: true,
    }));
    const parsed = parsePlan(JSON.stringify({ strategy: 'team', reason: 'много', steps }), allowed);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const work = parsed.plan.steps.filter((step) => step.kind === 'research');
    expect(work.length).toBeLessThanOrEqual(6);
    expect(work[0]?.modelId).toBeNull();
    expect(stepGroups(parsed.plan)[0]?.length).toBe(work.length);
  });

  it('rejects a reply that is not a plan', () => {
    expect(parsePlan('просто текст', allowed).ok).toBe(false);
  });
});

describe('model choice and budgets', () => {
  const fast = MODEL_CATALOG.find((model) => model.id === 'demo-sprinter');
  const critic = MODEL_CATALOG.find((model) => model.id === 'demo-critic');
  if (!fast || !critic) throw new Error('demo models missing');

  it('keeps the planner choice when that model is ready, otherwise the stronger profile', () => {
    const candidates = [toCandidate(fast, live(fast)), toCandidate(critic, live(critic))];
    const stats = new Map<string, LearnedStats>([
      ['demo-sprinter', { successes: 1, failures: 4, latencyEmaMs: 20_000 }],
      ['demo-critic', { successes: 9, failures: 1, latencyEmaMs: 400 }],
    ]);
    const pinned = chooseModel(
      { id: 's', title: 'Проверить', kind: 'critique', modelId: 'demo-sprinter', parallelGroup: null, brief: 'проверь', needsTools: false },
      candidates,
      (id) => stats.get(id),
    );
    expect(pinned?.model.id).toBe('demo-sprinter');
    const free = chooseModel(
      { id: 's', title: 'Проверить', kind: 'critique', modelId: null, parallelGroup: null, brief: 'проверь', needsTools: false },
      candidates,
      (id) => stats.get(id),
    );
    expect(free?.model.id).toBe('demo-critic');
    expect(scoreCandidate(candidates[1]!, 'critique', stats.get('demo-critic'))).toBeGreaterThan(
      scoreCandidate(candidates[0]!, 'critique', stats.get('demo-sprinter')),
    );
  });

  it('does not pick a cooling model when another is ready', () => {
    const candidates = [toCandidate(fast, live(fast, 'cooling')), toCandidate(critic, live(critic, 'ready'))];
    const picked = chooseModel(
      { id: 's', title: 'Ответить', kind: 'answer', modelId: 'demo-sprinter', parallelGroup: null, brief: 'ответь', needsTools: false },
      candidates,
      () => undefined,
    );
    expect(picked?.model.id).toBe('demo-critic');
  });

  it('falls back to one answer when a plan cannot be read', () => {
    const plan = fallbackPlan('привет', 'chat');
    expect(plan.strategy).toBe('direct');
    expect(plan.steps).toHaveLength(1);
  });
});
