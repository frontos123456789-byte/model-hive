import type { AgentPreferences } from '../types.js';

/** Tools a person can switch off. File tools in Code Mode stay on. */
export const TOGGLEABLE_TOOLS = [
  'web_search',
  'fetch_url',
  'wikipedia',
  'current_time',
  'calculator',
  'convert',
  'weather',
  'run_code',
  'save_note',
  'search_notes',
] as const;

export type ToggleableToolName = (typeof TOGGLEABLE_TOOLS)[number];

export const AGENT_STEP_MIN = 1;
export const AGENT_STEP_MAX = 40;

export function normalizeAgent(input: unknown): AgentPreferences {
  const source = input && typeof input === 'object' ? (input as { tools?: unknown; maxSteps?: unknown }) : {};
  const stored = source.tools && typeof source.tools === 'object' ? (source.tools as Record<string, unknown>) : null;
  const tools: Record<string, boolean> = {};
  for (const name of TOGGLEABLE_TOOLS) {
    tools[name] = stored ? stored[name] !== false : true;
  }
  const parsed = typeof source.maxSteps === 'number' ? source.maxSteps : Number.NaN;
  const maxSteps = Number.isInteger(parsed) ? Math.min(AGENT_STEP_MAX, Math.max(AGENT_STEP_MIN, parsed)) : 25;
  return { tools, maxSteps };
}

export function clampSteps(value: number, fallback = 25): number {
  if (!Number.isInteger(value)) return Math.min(AGENT_STEP_MAX, Math.max(AGENT_STEP_MIN, fallback));
  return Math.min(AGENT_STEP_MAX, Math.max(AGENT_STEP_MIN, value));
}
