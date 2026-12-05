import type {
  LlmMessage,
  LlmToolCall,
  ModelDefinition,
  ModelPublic,
  ProviderId,
  ModelPreference,
  ProviderStreamEvent,
  TaskKind,
} from '../types.js';
import type { ModelProvider } from '../providers/types.js';
import type { LlmPurpose, LlmToolSpec } from '../providers/types.js';
import { ProviderError, isTransientStatus } from '../providers/errors.js';
import { classifyTask, type Classification } from './classifier.js';
import type { ModelRuntime } from '../models/runtime.js';

export interface RouteRequest {
  messages: LlmMessage[];
  signal: AbortSignal;
  task?: TaskKind;
  purpose: LlmPurpose;
  preferredModelId?: string;
  /** Ranking bias used when no specific model is pinned, and as the fallback order. */
  preference?: ModelPreference;
  temperature?: number;
  maxTokens?: number;
  maxAttempts?: number;
  /** OpenAI-style tools. When set, only models flagged `tools` are eligible if requireTools is true. */
  tools?: LlmToolSpec[];
  requireTools?: boolean;
  /** Tries on the same model for transient 503/429 before falling back (default 3). */
  sameModelTries?: number;
}

/** Same-model tries for a transient provider error (503 UNAVAILABLE, 429…). */
export const SAME_MODEL_TRIES = 3;
const MAX_BACKOFF_MS = 10_000;

/**
 * Exponential backoff: 1 s, 2 s, 4 s… or what the provider asked for via
 * Retry-After. Null when the wait would be too long to hold the request open.
 */
export function backoffDelay(tryNo: number, retryAfterMs: number | null): number | null {
  const exponential = 1_000 * 2 ** Math.max(0, tryNo - 1);
  const wanted = Math.max(exponential, retryAfterMs ?? 0);
  return wanted > MAX_BACKOFF_MS ? null : wanted;
}

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new DOMException('Aborted', 'AbortError'));
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true },
    );
  });
}

export type RouteEvent =
  | { type: 'classified'; classification: Classification }
  | { type: 'route'; model: ModelPublic; attempt: number; reason: string }
  | { type: 'warning'; modelId: string; modelLabel: string; message: string; status: number }
  | {
      type: 'retry';
      modelId: string;
      modelLabel: string;
      /** The try about to start, 2…maxAttempts. */
      attempt: number;
      maxAttempts: number;
      delayMs: number;
      status: number;
      message: string;
    }
  | { type: 'reset' }
  | { type: 'delta'; content?: string; reasoning?: string }
  | { type: 'tool_calls'; calls: LlmToolCall[] }
  | { type: 'usage'; inputTokens?: number; outputTokens?: number }
  | {
      type: 'done';
      modelId: string;
      modelLabel: string;
      modelColor: string;
      switches: number;
      classification: Classification;
      usage: { inputTokens: number; outputTokens: number };
    };

export class AllModelsFailedError extends Error {
  readonly attempts: Array<{ modelId: string; message: string; status: number }>;
  readonly partial: boolean;

  constructor(attempts: Array<{ modelId: string; message: string; status: number }>, partial: boolean) {
    // The router's own "nothing left to try" note hides the real cause: show what a provider said.
    const last = [...attempts].reverse().find((attempt) => attempt.modelId !== 'router') ?? attempts.at(-1);
    super(
      attempts.length === 0
        ? 'Нет доступных моделей. Проверьте ключи провайдеров и лимиты в настройках.'
        : `Все модели недоступны. Последняя ошибка: ${last?.message ?? 'неизвестно'}`,
    );
    this.name = 'AllModelsFailedError';
    this.attempts = attempts;
    this.partial = partial;
  }
}

interface RankedModel {
  model: ModelDefinition;
  public: ModelPublic;
  rank: number;
}

/** Extra rank so a user preference beats the random jitter without ignoring outages. */
export function preferenceBoost(
  model: { scores: Record<TaskKind, number>; speed: number },
  preference: ModelPreference = 'auto',
): number {
  if (preference === 'fast') return model.speed * 4;
  if (preference === 'smart') return model.scores.reasoning * 4;
  if (preference === 'code') return model.scores.code * 4;
  return 0;
}

const CONTINUE_DIRECTIVE =
  'Продолжи ответ ровно с места, где оборвался предыдущий поток. Не повторяй уже написанный текст, не начинай заново и не извиняйся. Просто продолжи.';

export class ModelRouter {
  private readonly catalog: ModelDefinition[];
  private readonly providers: Map<ProviderId, ModelProvider>;
  readonly runtime: ModelRuntime;

  constructor(catalog: ModelDefinition[], providers: Map<ProviderId, ModelProvider>, runtime: ModelRuntime) {
    this.catalog = catalog;
    this.providers = providers;
    this.runtime = runtime;
  }

  configuredCount(): number {
    return this.catalog.filter((model) => !model.demo && this.providers.get(model.provider)?.configured).length;
  }

  classify(input: string, historyChars = 0): Classification {
    return classifyTask(input, historyChars);
  }

  private ranked(task: TaskKind, estimatedTokens: number, preference: ModelPreference = 'auto'): RankedModel[] {
    const hasReal = this.configuredCount() > 0;
    const ranked: RankedModel[] = [];
    for (const model of this.catalog) {
      const provider = this.providers.get(model.provider);
      if (!provider?.configured) continue;
      if (estimatedTokens > 0 && estimatedTokens * 1.15 + 1_500 > model.contextWindow && task === 'long_context') {
        continue;
      }
      const publicModel = this.runtime.getPublic(model);
      const remaining =
        (publicModel.quota.minuteLimit - publicModel.quota.minuteUsed) / Math.max(1, publicModel.quota.minuteLimit) +
        (publicModel.quota.dayLimit - publicModel.quota.dayUsed) / Math.max(1, publicModel.quota.dayLimit);
      const availability = this.runtime.isAvailable(model);
      const healthPenalty = availability ? 0 : 10_000;
      // Real providers always outrank the demo engine when one is configured.
      const demoPenalty = hasReal && model.demo ? 5_000 : 0;
      const rank =
        model.scores[task] * 2 +
        model.speed * 0.22 +
        Math.max(0, remaining) * 4 +
        (availability ? 18 : 0) -
        healthPenalty -
        demoPenalty +
        preferenceBoost(model, preference) +
        Math.random() * 1.6;
      ranked.push({ model, public: publicModel, rank });
    }
    ranked.sort((a, b) => b.rank - a.rank);
    return ranked;
  }

  availableModels(): ModelPublic[] {
    return this.runtime.snapshot().filter((model) => model.providerConfigured);
  }

  selectModel(
    task: TaskKind,
    options: {
      exclude?: Set<string>;
      estimatedTokens?: number;
      preferredModelId?: string;
      preference?: ModelPreference;
      requireTools?: boolean;
    } = {},
  ): RankedModel | null {
    const ranked = this.ranked(task, options.estimatedTokens ?? 0, options.preference ?? 'auto').filter(
      (entry) =>
        !options.exclude?.has(entry.model.id) &&
        this.runtime.isAvailable(entry.model) &&
        (!options.requireTools || entry.model.tools),
    );
    if (options.preferredModelId) {
      const preferred = ranked.find((entry) => entry.model.id === options.preferredModelId);
      if (preferred) return preferred;
    }
    return ranked[0] ?? null;
  }

  /**
   * Director team selection: prefer provider diversity and never let demo
   * branches outnumber the real models when at least two real models exist.
   */
  selectTeam(
    task: TaskKind,
    count = 3,
    options: { exclude?: Set<string>; estimatedTokens?: number; requireTools?: boolean } = {},
  ): ModelPublic[] {
    const all = this.ranked(task, options.estimatedTokens ?? 0).filter(
      (entry) =>
        !options.exclude?.has(entry.model.id) &&
        this.runtime.isAvailable(entry.model) &&
        (!options.requireTools || entry.model.tools),
    );
    const realCount = all.filter((entry) => !entry.model.demo).length;
    const viable = realCount >= 2 ? all.filter((entry) => !entry.model.demo) : all;
    const picked: RankedModel[] = [];
    const usedProviders = new Set<ProviderId>();
    const remaining = [...viable];
    while (picked.length < Math.min(count, viable.length) && remaining.length > 0) {
      let bestIndex = 0;
      let bestScore = -Infinity;
      remaining.forEach((entry, index) => {
        const diversity = usedProviders.has(entry.model.provider) ? 0 : 14;
        const value = entry.rank + diversity;
        if (value > bestScore) {
          bestScore = value;
          bestIndex = index;
        }
      });
      const [chosen] = remaining.splice(bestIndex, 1);
      if (!chosen) break;
      picked.push(chosen);
      usedProviders.add(chosen.model.provider);
    }
    return picked.map((entry) => entry.public);
  }

  selectReviewer(task: TaskKind, excludeIds: string[], estimatedTokens = 0): ModelPublic | null {
    const hasReal = this.configuredCount() > 0;
    const candidates = this.ranked(task, estimatedTokens).filter(
      (entry) => !excludeIds.includes(entry.model.id) && this.runtime.isAvailable(entry.model),
    );
    const nonDemo = candidates.filter((entry) => !entry.model.demo);
    const pool = hasReal && nonDemo.length > 0 ? nonDemo : candidates;
    return pool[0]?.public ?? null;
  }

  async *stream(request: RouteRequest): AsyncGenerator<RouteEvent> {
    const lastUser = [...request.messages].reverse().find((message) => message.role === 'user')?.content ?? '';
    const historyChars = request.messages.reduce((sum, message) => sum + message.content.length, 0) - lastUser.length;
    const classification = request.task
      ? { ...classifyTask(lastUser, historyChars), task: request.task }
      : classifyTask(lastUser, historyChars);
    yield { type: 'classified', classification };

    const attempted = new Set<string>();
    const failures: Array<{ modelId: string; message: string; status: number }> = [];
    const maxAttempts = request.maxAttempts ?? (request.purpose === 'code' ? 3 : 4);
    const usage = { inputTokens: 0, outputTokens: 0 };
    let accumulated = '';
    let switches = 0;
    let lastModel: ModelPublic | null = null;
    let emittedSegment = false;
    let needsReset = false;

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      const chosen = this.selectModel(classification.task, {
        exclude: attempted,
        estimatedTokens: classification.estimatedTokens,
        preferredModelId: attempt === 0 ? request.preferredModelId : undefined,
        preference: request.preference,
        requireTools: request.requireTools,
      });
      if (!chosen) {
        failures.push({
          modelId: 'router',
          status: 503,
          message: request.requireTools
            ? 'Нет моделей с вызовом инструментов. Включите такого провайдера или выключите режим агента.'
            : 'Нет доступных моделей: лимиты исчерпаны или ключи не настроены',
        });
        break;
      }
      if (!this.runtime.reserve(chosen.model)) {
        attempted.add(chosen.model.id);
        failures.push({ modelId: chosen.model.id, status: 429, message: 'Лимит модели исчерпан до отправки запроса' });
        continue;
      }

      const provider = this.providers.get(chosen.model.provider);
      if (!provider) {
        attempted.add(chosen.model.id);
        continue;
      }

      lastModel = this.runtime.getPublic(chosen.model);
      const requested = request.preferredModelId;
      const preference = request.preference ?? 'auto';
      const reason =
        attempt === 0 && requested && chosen.model.id !== requested
          ? `модель «${requested}» недоступна, берём запасную`
          : attempt === 0 && preference !== 'auto'
            ? `предпочтение: ${preference}`
            : attempt === 0
              ? `классификация: ${classification.task} · score ${chosen.model.scores[classification.task]}`
              : 'fallback после лимита или ошибки';
      switches = attempt;
      yield { type: 'route', model: lastModel, attempt, reason };

      if (needsReset) {
        yield { type: 'reset' };
        accumulated = '';
        needsReset = false;
      }

      let messages = request.messages;
      if (accumulated && request.purpose === 'chat' && !request.tools?.length) {
        messages = [
          ...request.messages,
          { role: 'assistant', content: accumulated },
          { role: 'user', content: CONTINUE_DIRECTIVE },
        ];
      }

      // Same model first: a transient 503/429 often clears in a few seconds.
      const sameModelTries = Math.max(1, request.sameModelTries ?? SAME_MODEL_TRIES);
      let failedOver = false;
      for (let tryNo = 1; !failedOver; tryNo += 1) {
        const started = Date.now();
        let finishSeen = false;
        const toolParts = new Map<number, { id: string; name: string; arguments: string; extra?: Record<string, unknown> }>();
        try {
            for await (const event of provider.stream({
              model: chosen.model,
              messages,
              purpose: request.purpose,
              temperature: request.temperature ?? (request.purpose === 'chat' ? 0.7 : 0.35),
              maxTokens: request.maxTokens ?? (request.purpose === 'code' ? 8_192 : 4_096),
              signal: request.signal,
              tools: request.tools,
            })) {
              if (event.type === 'tool_delta' && event.tool) {
                emittedSegment = true;
                const index = event.tool.index;
                const slot = toolParts.get(index) ?? { id: '', name: '', arguments: '' };
                if (event.tool.id) slot.id = event.tool.id;
                if (event.tool.name) slot.name += event.tool.name;
                if (event.tool.arguments) slot.arguments += event.tool.arguments;
                if (event.tool.extra) slot.extra = event.tool.extra;
                toolParts.set(index, slot);
              } else if (event.type === 'delta') {
                if (event.content) {
                  accumulated += event.content;
                  emittedSegment = true;
                }
                yield { type: 'delta', content: event.content, reasoning: event.reasoning };
              } else if (event.type === 'usage') {
                usage.inputTokens = Math.max(usage.inputTokens, event.usage?.inputTokens ?? 0);
                usage.outputTokens += event.usage?.outputTokens ?? 0;
                yield { type: 'usage', ...event.usage };
              } else if (event.type === 'finish') {
                finishSeen = true;
              }
            }
            if (!finishSeen) {
              // Providers may omit the finish frame; a normally closed stream still
              // counts as success if it produced tokens.
              if (!emittedSegment) throw new ProviderError({ message: 'Пустой ответ модели', status: 502, code: 'EMPTY_RESPONSE' });
            }
            this.runtime.recordSuccess(chosen.model.id, Date.now() - started);
            const calls: LlmToolCall[] = [...toolParts.entries()]
              .sort((a, b) => a[0] - b[0])
              .map(([index, call]) => ({
                id: call.id || `call_${index}`,
                name: call.name.trim(),
                arguments: call.arguments || '{}',
                ...(call.extra ? { extra: call.extra } : {}),
              }))
              .filter((call) => call.name);
            if (calls.length > 0) yield { type: 'tool_calls', calls };
            yield {
              type: 'done',
              modelId: chosen.model.id,
              modelLabel: chosen.model.label,
              modelColor: chosen.model.color,
              switches,
              classification,
              usage: {
                inputTokens: usage.inputTokens || Math.ceil(request.messages.reduce((sum, m) => sum + m.content.length, 0) / 4),
                outputTokens: usage.outputTokens || Math.ceil(accumulated.length / 4),
              },
            };
            return;
        } catch (error) {
          if (request.signal.aborted) throw new DOMException('Aborted', 'AbortError');
          const providerError =
            error instanceof ProviderError
              ? error
              : new ProviderError({
                  message: error instanceof Error ? error.message : 'Неизвестная ошибка провайдера',
                  status: 500,
                });
          const message = providerError.message;
          // Visible in the host's logs (no keys or prompts here, only status and the provider's text).
          console.warn(`[router] ${chosen.model.id} try ${tryNo} failed: HTTP ${providerError.status}: ${message.slice(0, 300)}`);
          const delayMs = backoffDelay(tryNo, providerError.retryAfterMs);
          const canRetry =
            tryNo < sameModelTries &&
            !emittedSegment &&
            providerError.retryable &&
            isTransientStatus(providerError.status) &&
            delayMs !== null;
          if (canRetry && delayMs !== null) {
            yield {
              type: 'retry',
              modelId: chosen.model.id,
              modelLabel: chosen.model.label,
              attempt: tryNo + 1,
              maxAttempts: sameModelTries,
              delayMs,
              status: providerError.status,
              message,
            };
            await abortableSleep(delayMs, request.signal);
            if (this.runtime.reserve(chosen.model)) continue;
          }
          attempted.add(chosen.model.id);
          failures.push({ modelId: chosen.model.id, message, status: providerError.status });
          this.runtime.recordFailure(chosen.model.id, providerError.status, message, providerError.retryAfterMs);
          yield {
            type: 'warning',
            modelId: chosen.model.id,
            modelLabel: chosen.model.label,
            message,
            status: providerError.status,
          };
          if (emittedSegment && request.purpose === 'code') needsReset = true;
          emittedSegment = false;
          failedOver = true;
        }
      }
      if (attempt + 1 >= maxAttempts) break;
    }

    throw new AllModelsFailedError(failures, Boolean(accumulated));
  }

  async complete(
    request: Omit<RouteRequest, 'signal'> & { signal?: AbortSignal },
  ): Promise<{ text: string; model: ModelPublic; classification: Classification; usage: { inputTokens: number; outputTokens: number } }> {
    const controller = new AbortController();
    const signal = request.signal ?? controller.signal;
    let text = '';
    let model: ModelPublic | null = null;
    let classification: Classification | null = null;
    let usage = { inputTokens: 0, outputTokens: 0 };
    for await (const event of this.stream({ ...request, signal })) {
      if (event.type === 'delta' && event.content) text += event.content;
      else if (event.type === 'route') model = event.model;
      else if (event.type === 'classified') classification = event.classification;
      else if (event.type === 'done') {
        usage = event.usage;
        return { text, model: model as ModelPublic, classification: classification as Classification, usage };
      }
    }
    throw new AllModelsFailedError([], Boolean(text));
  }
}

export type { ProviderStreamEvent };
