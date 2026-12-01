import type { LlmMessage, ModelDefinition, ModelPublic } from '../types.js';
import type { ModelRouter } from '../routing/router.js';
import { AllModelsFailedError } from '../routing/router.js';
import { isAbortError } from '../providers/errors.js';
import { runAgentLoop } from '../agent/loop.js';
import type { AgentSource, ToolContext, ToolDefinition } from '../agent/registry.js';
import { parsePlan, stepGroups, type OrchestraPlan, type PlanStep } from './plan.js';
import { chooseModel, toCandidate, type Candidate, type LearnedStats } from './select.js';
import { criticSystem, mergeSystem, plannerSystem, workerSystem } from './prompts.js';

export interface OrchestraBudget {
  deadline: number;
  maxTokens: number;
  maxSteps: number;
}

export interface PublicStep {
  id: string;
  title: string;
  kind: PlanStep['kind'];
  status: 'pending' | 'active' | 'done' | 'failed' | 'skipped';
  modelId?: string;
  modelLabel?: string;
  modelColor?: string;
}

export interface OrchestraArtifact {
  id: string;
  title: string;
  language: string;
  content: string;
}

export type OrchestraEvent =
  | { type: 'plan'; reason: string; steps: PublicStep[] }
  | { type: 'plan_update'; reason: string; steps: PublicStep[] }
  | { type: 'worker_start'; stepId: string; title: string; model: ModelPublic }
  | { type: 'worker_delta'; stepId: string; content: string }
  | { type: 'worker_done'; stepId: string; ok: boolean; preview: string }
  | { type: 'tool_start'; stepId: string; id: string; name: string; summary: string; href?: string }
  | { type: 'tool_end'; stepId: string; id: string; name: string; ok: boolean; summary: string; preview?: string; href?: string; sources: AgentSource[] }
  | { type: 'critic'; ok: boolean; summary: string; modelLabel: string }
  | { type: 'artifact'; artifact: OrchestraArtifact }
  | { type: 'delta'; content: string }
  | { type: 'source'; source: AgentSource }
  | { type: 'warning'; modelId: string; modelLabel: string; message: string; status: number }
  | { type: 'done'; text: string; model: ModelPublic | null; sources: AgentSource[]; steps: PublicStep[]; artifacts: OrchestraArtifact[]; usage: { inputTokens: number; outputTokens: number } };

export interface OrchestraRequest {
  router: ModelRouter;
  catalog: ModelDefinition[];
  question: string;
  messages: LlmMessage[];
  tools: ToolDefinition[];
  context: ToolContext;
  signal: AbortSignal;
  contextKind?: 'chat' | 'code';
  temperature?: number;
  timeBudgetMs?: number;
  maxTokens?: number;
  maxSteps?: number;
  readSteer?: () => string;
}

const DEFAULT_TIME_MS = 90_000;
const DEFAULT_TOKENS = 16_000;
const DEFAULT_STEPS = 25;

function publicSteps(plan: OrchestraPlan, status: PublicStep['status'] = 'pending'): PublicStep[] {
  return plan.steps.map((step) => ({
    id: step.id,
    title: step.title,
    kind: step.kind,
    status,
    modelId: step.modelId ?? undefined,
  }));
}

function clip(text: string, max = 280): string {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

function fenceArtifacts(text: string): OrchestraArtifact[] {
  const artifacts: OrchestraArtifact[] = [];
  const pattern = /```([a-zA-Z0-9+-]*)\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = pattern.exec(text))) {
    const content = match[2]?.trim() ?? '';
    if (content.length < 40) continue;
    index += 1;
    artifacts.push({
      id: `art-${index}`,
      title: index === 1 ? 'Материал' : `Материал ${index}`,
      language: match[1] || 'text',
      content,
    });
  }
  return artifacts;
}

async function completeText(
  router: ModelRouter,
  messages: LlmMessage[],
  signal: AbortSignal,
  preferredModelId: string | undefined,
  temperature: number,
): Promise<{ text: string; model: ModelPublic | null; usage: { inputTokens: number; outputTokens: number } }> {
  let text = '';
  let model: ModelPublic | null = null;
  let usage = { inputTokens: 0, outputTokens: 0 };
  for await (const event of router.stream({
    messages,
    purpose: 'chat',
    signal,
    temperature,
    preferredModelId,
    maxTokens: 2_048,
    maxAttempts: 3,
  })) {
    if (event.type === 'delta' && event.content) text += event.content;
    else if (event.type === 'route') model = event.model;
    else if (event.type === 'done') usage = event.usage;
  }
  return { text, model, usage };
}

export async function* runOrchestrator(request: OrchestraRequest): AsyncGenerator<OrchestraEvent> {
  const budget: OrchestraBudget = {
    deadline: Date.now() + (request.timeBudgetMs ?? DEFAULT_TIME_MS),
    maxTokens: request.maxTokens ?? DEFAULT_TOKENS,
    maxSteps: request.maxSteps ?? DEFAULT_STEPS,
  };
  let spentSteps = 0;
  let spentTokens = 0;
  const sources: AgentSource[] = [];
  const seen = new Set<string>();
  const remember = (list: AgentSource[]) => {
    for (const source of list) {
      if (!source.url || seen.has(source.url)) continue;
      seen.add(source.url);
      sources.push(source);
    }
  };

  const candidates: Candidate[] = request.catalog
    .map((model) => {
      const live = request.router.runtime.getPublic(model);
      return live.providerConfigured ? toCandidate(model, live) : null;
    })
    .filter((item): item is Candidate => Boolean(item));
  const allowed = new Set(candidates.map((item) => item.model.id));
  const statsOf = (id: string): LearnedStats | undefined => request.router.runtime.learned(id);

  const overBudget = () => Date.now() >= budget.deadline || spentSteps >= budget.maxSteps || spentTokens >= budget.maxTokens;
  const bump = (usage?: { inputTokens: number; outputTokens: number }) => {
    spentSteps += 1;
    spentTokens += (usage?.inputTokens ?? 0) + (usage?.outputTokens ?? 0);
  };

  let plan = await draftPlan(request, candidates, allowed, budget, () => {
    spentSteps += 1;
  });
  let view = publicSteps(plan);
  yield { type: 'plan', reason: plan.reason, steps: view };

  const drafts = new Map<string, string>();
  let criticNote = '';
  let finalText = '';
  let finalModel: ModelPublic | null = null;
  const artifacts: OrchestraArtifact[] = [];
  let replanned = false;

  const setStatus = (id: string, status: PublicStep['status'], model?: ModelPublic) => {
    view = view.map((step) =>
      step.id === id
        ? {
            ...step,
            status,
            modelId: model?.id ?? step.modelId,
            modelLabel: model?.label ?? step.modelLabel,
            modelColor: model?.color ?? step.modelColor,
          }
        : step,
    );
  };

  for (const group of stepGroups(plan)) {
    if (request.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const steer = request.readSteer?.().trim();
    if (steer) {
      for (const step of group) {
        if (step.kind === 'merge' || step.kind === 'critique') continue;
        step.brief = `${step.brief}\n\nУточнение пользователя по ходу: ${steer}`;
      }
      yield { type: 'plan_update', reason: `Уточнение: ${steer.slice(0, 140)}`, steps: view };
    }
    if (overBudget()) {
      for (const step of group) setStatus(step.id, 'skipped');
      yield { type: 'plan_update', reason: 'Остановился: кончился бюджет шагов, токенов или времени.', steps: view };
      break;
    }

    const parallel = group.length > 1;
    if (!parallel) {
      const step = group[0];
      if (!step) continue;
      const produced = yield* runStep(step);
      if (produced === 'replan') break;
      continue;
    }

    // Parallel workers share one channel so the client sees them overlap.
    const channel: OrchestraEvent[] = [];
    let wake: (() => void) | null = null;
    const push = (event: OrchestraEvent) => {
      channel.push(event);
      wake?.();
      wake = null;
    };
    const jobs = group.map((step) =>
      (async () => {
        const local: OrchestraEvent[] = [];
        const gen = runStep(step, local);
        let next = await gen.next();
        while (!next.done) {
          push(next.value);
          next = await gen.next();
        }
        for (const event of local) push(event);
      })(),
    );
    const joined = Promise.all(jobs);
    let finished = false;
    void joined.finally(() => {
      finished = true;
      wake?.();
    });
    while (!finished || channel.length > 0) {
      if (channel.length === 0) await new Promise<void>((resolve) => { wake = resolve; });
      while (channel.length > 0) {
        const event = channel.shift();
        if (event) yield event;
      }
    }
  }

  if (!finalText.trim()) {
    finalText = [...drafts.values()].filter(Boolean).join('\n\n') || 'Не удалось собрать ответ.';
  }
  for (const artifact of fenceArtifacts(finalText)) {
    artifacts.push(artifact);
    yield { type: 'artifact', artifact };
  }
  yield {
    type: 'done',
    text: finalText.trim(),
    model: finalModel,
    sources,
    steps: view,
    artifacts,
    usage: { inputTokens: spentTokens, outputTokens: spentTokens },
  };

  async function* runStep(step: PlanStep, sink?: OrchestraEvent[]): AsyncGenerator<OrchestraEvent, 'ok' | 'replan'> {
    const emit = (event: OrchestraEvent) => {
      if (sink) sink.push(event);
    };
    const chosen = chooseModel(step, candidates, statsOf);
    if (!chosen) {
      setStatus(step.id, 'failed');
      const event: OrchestraEvent = { type: 'plan_update', reason: `Нет модели для «${step.title}»`, steps: view };
      if (sink) sink.push(event);
      else yield event;
      return 'ok';
    }
    setStatus(step.id, 'active', chosen.live);
    const start: OrchestraEvent = { type: 'worker_start', stepId: step.id, title: step.title, model: chosen.live };
    if (sink) sink.push(start);
    else yield start;

    const prior = [...drafts.entries()].map(([id, text]) => `### ${id}\n${text.slice(0, 2_000)}`).join('\n\n');
    try {
      if (step.kind === 'critique') {
        const result = await completeText(
          request.router,
          [
            { role: 'system', content: criticSystem() },
            { role: 'user', content: prior || step.brief },
          ],
          request.signal,
          chosen.model.id,
          0.2,
        );
        bump(result.usage);
        let ok = true;
        let summary = result.text.trim();
        try {
          const parsed = JSON.parse(summary.slice(summary.indexOf('{'), summary.lastIndexOf('}') + 1)) as { ok?: boolean; summary?: string };
          ok = parsed.ok !== false;
          summary = parsed.summary?.trim() || summary;
        } catch {
          ok = true;
        }
        criticNote = summary;
        drafts.set(step.id, summary);
        setStatus(step.id, 'done', result.model ?? chosen.live);
        const verdict: OrchestraEvent = { type: 'critic', ok, summary: clip(summary, 400), modelLabel: (result.model ?? chosen.live).label };
        if (sink) sink.push(verdict);
        else yield verdict;
        const done: OrchestraEvent = { type: 'worker_done', stepId: step.id, ok, preview: clip(summary) };
        if (sink) sink.push(done);
        else yield done;
        return 'ok';
      }

      if (step.kind === 'merge' || (step.kind === 'answer' && !step.needsTools)) {
        const system = step.kind === 'merge' ? mergeSystem() : workerSystem(false);
        const user = step.kind === 'merge'
          ? `Вопрос:\n${request.question}\n\nЧерновики:\n${prior}\n\nПроверка:\n${criticNote || 'нет'}`
          : step.brief;
        let text = '';
        let model = chosen.live;
        for await (const event of request.router.stream({
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
          purpose: 'chat',
          signal: request.signal,
          temperature: request.temperature ?? 0.5,
          preferredModelId: chosen.model.id,
          maxTokens: 2_048,
          maxAttempts: 3,
        })) {
          if (event.type === 'delta' && event.content) {
            text += event.content;
            const delta: OrchestraEvent = step.kind === 'merge' || step.kind === 'answer'
              ? { type: 'delta', content: event.content }
              : { type: 'worker_delta', stepId: step.id, content: event.content };
            if (sink) sink.push(delta);
            else yield delta;
          } else if (event.type === 'route') model = event.model;
          else if (event.type === 'warning') {
            const warning: OrchestraEvent = { type: 'warning', modelId: event.modelId, modelLabel: event.modelLabel, message: event.message, status: event.status };
            if (sink) sink.push(warning);
            else yield warning;
          } else if (event.type === 'done') bump(event.usage);
        }
        drafts.set(step.id, text);
        if (step.kind === 'merge' || step.kind === 'answer') {
          finalText = text;
          finalModel = model;
        }
        setStatus(step.id, 'done', model);
        const done: OrchestraEvent = { type: 'worker_done', stepId: step.id, ok: true, preview: clip(text) };
        if (sink) sink.push(done);
        else yield done;
        return 'ok';
      }

      let text = '';
      let model: ModelPublic | null = chosen.live;
      const workerMessages: LlmMessage[] = [
        { role: 'system', content: workerSystem(step.needsTools) },
        { role: 'user', content: `${step.brief}\n\nВопрос пользователя:\n${request.question}` },
      ];
      if (step.needsTools && request.tools.length > 0) {
        for await (const event of runAgentLoop({
          router: request.router,
          messages: workerMessages,
          tools: request.tools,
          context: request.context,
          signal: request.signal,
          maxSteps: Math.min(4, Math.max(1, budget.maxSteps - spentSteps)),
          timeBudgetMs: Math.max(5_000, budget.deadline - Date.now()),
          temperature: request.temperature ?? 0.4,
          preferredModelId: chosen.model.id,
          purpose: 'chat',
          requireTools: true,
        })) {
          if (event.type === 'delta') {
            text += event.content;
            const delta: OrchestraEvent = { type: 'worker_delta', stepId: step.id, content: event.content };
            if (sink) sink.push(delta);
            else yield delta;
          } else if (event.type === 'tool_start') {
            const tool: OrchestraEvent = { type: 'tool_start', stepId: step.id, id: event.id, name: event.name, summary: event.summary, href: event.href };
            if (sink) sink.push(tool);
            else yield tool;
          } else if (event.type === 'tool_end') {
            remember(event.sources);
            for (const source of event.sources) {
              const sourceEvent: OrchestraEvent = { type: 'source', source };
              if (sink) sink.push(sourceEvent);
              else yield sourceEvent;
            }
            const tool: OrchestraEvent = {
              type: 'tool_end',
              stepId: step.id,
              id: event.id,
              name: event.name,
              ok: event.ok,
              summary: event.summary,
              preview: event.preview,
              href: event.href,
              sources: event.sources,
            };
            if (sink) sink.push(tool);
            else yield tool;
          } else if (event.type === 'warning') {
            const warning: OrchestraEvent = { type: 'warning', modelId: event.modelId, modelLabel: event.modelLabel, message: event.message, status: event.status };
            if (sink) sink.push(warning);
            else yield warning;
          } else if (event.type === 'done') {
            text = event.text || text;
            model = event.model ?? model;
            bump(event.usage);
            remember(event.sources);
          }
        }
      } else {
        for await (const event of request.router.stream({
          messages: workerMessages,
          purpose: 'chat',
          signal: request.signal,
          temperature: request.temperature ?? 0.5,
          preferredModelId: chosen.model.id,
          maxTokens: 1_500,
          maxAttempts: 3,
        })) {
          if (event.type === 'delta' && event.content) {
            text += event.content;
            const delta: OrchestraEvent = { type: 'worker_delta', stepId: step.id, content: event.content };
            if (sink) sink.push(delta);
            else yield delta;
          } else if (event.type === 'warning') {
            const warning: OrchestraEvent = { type: 'warning', modelId: event.modelId, modelLabel: event.modelLabel, message: event.message, status: event.status };
            if (sink) sink.push(warning);
            else yield warning;
          } else if (event.type === 'route') model = event.model;
          else if (event.type === 'done') bump(event.usage);
        }
      }
      drafts.set(step.id, text);
      setStatus(step.id, text.trim() ? 'done' : 'failed', model ?? chosen.live);
      const done: OrchestraEvent = { type: 'worker_done', stepId: step.id, ok: Boolean(text.trim()), preview: clip(text) };
      if (sink) sink.push(done);
      else yield done;
      if (!text.trim() && !replanned && !overBudget()) {
        replanned = true;
        const again = await draftPlan(request, candidates, allowed, budget, () => { spentSteps += 1; }, `Шаг «${step.title}» ничего не вернул.`);
        plan = { ...again, steps: [...plan.steps.filter((item) => drafts.has(item.id)), ...again.steps.filter((item) => !drafts.has(item.id))] };
        view = [
          ...view.filter((item) => item.status === 'done' || item.status === 'failed'),
          ...publicSteps({ ...plan, steps: plan.steps.filter((item) => !drafts.has(item.id)) }),
        ];
        const update: OrchestraEvent = { type: 'plan_update', reason: 'Шаг пустой, план пересобран.', steps: view };
        if (sink) sink.push(update);
        else yield update;
        return 'replan';
      }
      return 'ok';
    } catch (error) {
      if (request.signal.aborted || isAbortError(error)) throw new DOMException('Aborted', 'AbortError');
      const message = error instanceof AllModelsFailedError ? error.message : error instanceof Error ? error.message : 'Сбой работника';
      const fallback = chooseModel({ ...step, modelId: null }, candidates, statsOf, new Set([chosen.model.id]));
      if (fallback && !overBudget()) {
        const warning: OrchestraEvent = { type: 'warning', modelId: chosen.model.id, modelLabel: chosen.model.label, message, status: 502 };
        if (sink) sink.push(warning);
        else yield warning;
        step.modelId = fallback.model.id;
        return yield* runStep(step, sink);
      }
      setStatus(step.id, 'failed');
      const done: OrchestraEvent = { type: 'worker_done', stepId: step.id, ok: false, preview: clip(message) };
      if (sink) sink.push(done);
      else yield done;
      return 'ok';
    }
  }
}

async function draftPlan(
  request: OrchestraRequest,
  candidates: Candidate[],
  allowed: Set<string>,
  budget: OrchestraBudget,
  countStep: () => void,
  extra = '',
): Promise<OrchestraPlan> {
  if (Date.now() >= budget.deadline) return fallbackPlan(request.question, request.contextKind ?? 'chat');
  const ready = candidates.filter((item) => item.live.health === 'ready');
  const pool = ready.length > 0 ? ready : candidates;
  try {
    const result = await completeText(
      request.router,
      [
        { role: 'system', content: plannerSystem(pool, request.contextKind ?? 'chat') },
        { role: 'user', content: extra ? `${request.question}\n\n${extra}` : request.question },
      ],
      request.signal,
      undefined,
      0.2,
    );
    countStep();
    const parsed = parsePlan(result.text, allowed);
    if (parsed.ok) return parsed.plan;
  } catch (error) {
    if (request.signal.aborted || isAbortError(error)) throw error;
  }
  return fallbackPlan(request.question, request.contextKind ?? 'chat');
}

/** Used only when the planner's JSON cannot be read. Not a script the model must follow. */
export function fallbackPlan(question: string, context: 'chat' | 'code'): OrchestraPlan {
  if (context === 'code') {
    return {
      strategy: 'team',
      reason: 'План не разобрался, делю сборку на страницу, стиль и поведение.',
      steps: [
        { id: 'page', title: 'Страница', kind: 'code', modelId: null, parallelGroup: 'build', brief: `Собери index.html по задаче:\n${question}`, needsTools: false },
        { id: 'style', title: 'Стили', kind: 'code', modelId: null, parallelGroup: 'build', brief: `Опиши визуал и styles.css для:\n${question}`, needsTools: false },
      ],
    };
  }
  return {
    strategy: 'direct',
    reason: 'План не разобрался, отвечаю одной моделью.',
    steps: [{ id: 'answer', title: 'Ответить', kind: 'answer', modelId: null, parallelGroup: null, brief: question, needsTools: false }],
  };
}

export async function assignCodePlan(
  router: ModelRouter,
  catalog: ModelDefinition[],
  brief: string,
  team: ModelPublic[],
  signal: AbortSignal,
): Promise<Map<string, { title: string; brief: string; modelId: string }>> {
  const candidates = catalog
    .filter((model) => team.some((member) => member.id === model.id))
    .map((model) => toCandidate(model, router.runtime.getPublic(model)));
  const allowed = new Set(candidates.map((item) => item.model.id));
  const result = await completeText(
    router,
    [
      { role: 'system', content: plannerSystem(candidates, 'code') },
      { role: 'user', content: brief },
    ],
    signal,
    undefined,
    0.2,
  );
  const parsed = parsePlan(result.text, allowed);
  const plan = parsed.ok ? parsed.plan : fallbackPlan(brief, 'code');
  const work = plan.steps.filter((step) => step.kind !== 'merge' && step.kind !== 'critique').slice(0, team.length);
  const assigned = new Map<string, { title: string; brief: string; modelId: string }>();
  work.forEach((step, index) => {
    const branch = team[index];
    if (!branch) return;
    assigned.set(branch.id, {
      title: step.title,
      brief: step.brief,
      modelId: step.modelId && allowed.has(step.modelId) ? step.modelId : branch.id,
    });
  });
  return assigned;
}
