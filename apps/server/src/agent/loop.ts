import type { LlmMessage, LlmToolCall, ModelPublic } from '../types.js';
import type { ModelRouter, RouteEvent } from '../routing/router.js';
import type { LlmPurpose } from '../providers/types.js';
import type { ModelPreference } from '../types.js';
import { isAbortError } from '../providers/errors.js';
import { config } from '../env.js';
import { clampSteps } from './prefs.js';
import {
  describeToolCall,
  executeTool,
  openAiTools,
  type AgentSource,
  type ToolContext,
  type ToolDefinition,
  type ToolOutcome,
} from './registry.js';

export interface AgentStep {
  id: string;
  name: string;
  summary: string;
  ok: boolean;
  preview?: string;
  href?: string;
}

export type AgentEvent =
  | Extract<RouteEvent, { type: 'classified' | 'route' | 'warning' | 'retry' | 'reset' }>
  | { type: 'delta'; content: string }
  | { type: 'usage'; inputTokens?: number; outputTokens?: number }
  | { type: 'tool_start'; id: string; name: string; summary: string; href?: string }
  | {
      type: 'tool_end';
      id: string;
      name: string;
      ok: boolean;
      summary: string;
      preview?: string;
      href?: string;
      sources: AgentSource[];
      file?: { path: string; content: string };
    }
  | {
      type: 'done';
      text: string;
      steps: AgentStep[];
      sources: AgentSource[];
      model: ModelPublic | null;
      usage: { inputTokens: number; outputTokens: number };
      stoppedReason?: 'steps' | 'time';
    };

export interface AgentLoopRequest {
  router: ModelRouter;
  messages: LlmMessage[];
  tools: ToolDefinition[];
  context: ToolContext;
  signal: AbortSignal;
  maxSteps?: number;
  timeBudgetMs?: number;
  temperature?: number;
  maxTokens?: number;
  purpose?: LlmPurpose;
  preference?: ModelPreference;
  preferredModelId?: string;
  requireTools?: boolean;
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || '{}') as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
}

function outcomePreview(outcome: ToolOutcome): string | undefined {
  return outcome.preview;
}

/**
 * One model turn, then tool results, then another turn, until the model
 * answers without tool calls or a step/time cap is hit. Nothing here chooses
 * which tool to call.
 */
export async function* runAgentLoop(request: AgentLoopRequest): AsyncGenerator<AgentEvent> {
  const maxSteps = clampSteps(request.maxSteps ?? config.agent.maxSteps, config.agent.maxSteps);
  const budgetMs = request.timeBudgetMs ?? config.agent.timeBudgetMs;
  const deadline = Date.now() + budgetMs;
  const transcript: LlmMessage[] = request.messages.map((message) => ({ ...message }));
  const steps: AgentStep[] = [];
  const sources: AgentSource[] = [];
  const seenUrls = new Set<string>();
  let visible = '';
  let model: ModelPublic | null = null;
  const usage = { inputTokens: 0, outputTokens: 0 };
  let stoppedReason: 'steps' | 'time' | undefined;

  const remember = (list: AgentSource[]) => {
    for (const source of list) {
      if (!source.url || seenUrls.has(source.url)) continue;
      seenUrls.add(source.url);
      sources.push(source);
    }
  };

  for (let step = 1; step <= maxSteps; step += 1) {
    if (request.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    if (Date.now() >= deadline) {
      stoppedReason = 'time';
      break;
    }

    let turnText = '';
    let calls: LlmToolCall[] = [];
    try {
      for await (const event of request.router.stream({
        messages: transcript,
        purpose: request.purpose ?? 'chat',
        signal: request.signal,
        temperature: request.temperature,
        maxTokens: request.maxTokens,
        preference: request.preference,
        preferredModelId: request.preferredModelId,
        tools: openAiTools(request.tools),
        requireTools: request.requireTools !== false,
      })) {
        if (event.type === 'classified' || event.type === 'route' || event.type === 'warning' || event.type === 'retry') {
          if (event.type === 'route') model = event.model;
          yield event;
        } else if (event.type === 'reset') {
          turnText = '';
          calls = [];
          yield event;
        } else if (event.type === 'delta' && event.content) {
          turnText += event.content;
          visible += event.content;
          yield { type: 'delta', content: event.content };
        } else if (event.type === 'usage') {
          yield { type: 'usage', inputTokens: event.inputTokens, outputTokens: event.outputTokens };
        } else if (event.type === 'tool_calls') {
          calls = event.calls;
        } else if (event.type === 'done') {
          usage.inputTokens += event.usage.inputTokens;
          usage.outputTokens += event.usage.outputTokens;
          model = model ?? null;
        }
      }
    } catch (error) {
      if (request.signal.aborted || isAbortError(error)) throw new DOMException('Aborted', 'AbortError');
      throw error;
    }

    if (calls.length === 0) {
      yield { type: 'done', text: visible.trim(), steps, sources, model, usage };
      return;
    }

    transcript.push({ role: 'assistant', content: turnText, toolCalls: calls });
    for (const call of calls.slice(0, 6)) {
      if (request.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      if (Date.now() >= deadline) {
        stoppedReason = 'time';
        break;
      }
      const args = parseArgs(call.arguments);
      const described = describeToolCall(call.name, args);
      yield { type: 'tool_start', id: call.id, name: call.name, summary: described.summary, href: described.href };
      let outcome: ToolOutcome;
      try {
        outcome = await executeTool(call.name, args, request.tools, request.context);
      } catch (error) {
        if (request.signal.aborted || isAbortError(error)) throw new DOMException('Aborted', 'AbortError');
        outcome = {
          ok: false,
          summary: described.summary,
          content: error instanceof Error ? error.message : 'Инструмент завершился ошибкой',
          href: described.href,
          sources: [],
        };
      }
      remember(outcome.sources);
      steps.push({
        id: call.id,
        name: call.name,
        summary: described.summary,
        ok: outcome.ok,
        preview: outcomePreview(outcome),
        href: outcome.href ?? described.href,
      });
      yield {
        type: 'tool_end',
        id: call.id,
        name: call.name,
        ok: outcome.ok,
        summary: described.summary,
        preview: outcomePreview(outcome),
        href: outcome.href ?? described.href,
        sources: outcome.sources,
        file: outcome.file,
      };
      transcript.push({
        role: 'tool',
        content: outcome.content.slice(0, 12_000),
        toolCallId: call.id,
      });
    }
    if (stoppedReason) break;
    if (step === maxSteps) stoppedReason = 'steps';
  }

  const note =
    stoppedReason === 'time'
      ? 'Остановился: закончилось время.'
      : 'Остановился: закончился лимит шагов.';
  const text = visible.trim() ? `${visible.trim()}\n\n${note}` : note;
  yield { type: 'done', text, steps, sources, model, usage, stoppedReason };
}
