import type { ModelDefinition } from '../types.js';

/** What the orchestrator knows about a model before it looks at live health. */
export interface CapabilityProfile {
  reasoning: number;
  code: number;
  speed: number;
  longContext: number;
  vision: number;
  /** How reliably the model actually calls tools, not just whether the API allows it. */
  toolReliability: number;
  russian: number;
}

/**
 * Explicit profiles for every model in the catalog. Numbers are 0–100.
 * Vision stays low: the current pool is text-only.
 */
const PROFILES: Record<string, CapabilityProfile> = {
  'or-nemotron-3-ultra': { reasoning: 93, code: 90, speed: 46, longContext: 92, vision: 8, toolReliability: 72, russian: 70 },
  'or-gemma-4-31b': { reasoning: 76, code: 72, speed: 68, longContext: 84, vision: 10, toolReliability: 64, russian: 78 },
  'or-nemotron-35-lightning': { reasoning: 74, code: 78, speed: 86, longContext: 90, vision: 6, toolReliability: 60, russian: 68 },
  'or-gemma-4-26b': { reasoning: 70, code: 66, speed: 82, longContext: 78, vision: 8, toolReliability: 55, russian: 74 },
  'groq-qwen36-27b': { reasoning: 73, code: 74, speed: 96, longContext: 78, vision: 4, toolReliability: 84, russian: 80 },
  'groq-gpt-oss-120b': { reasoning: 89, code: 86, speed: 91, longContext: 83, vision: 6, toolReliability: 80, russian: 72 },
  'cerebras-qwen-32b': { reasoning: 84, code: 84, speed: 99, longContext: 81, vision: 4, toolReliability: 70, russian: 66 },
  'cerebras-llama-8b': { reasoning: 58, code: 56, speed: 100, longContext: 52, vision: 2, toolReliability: 20, russian: 62 },
  'google-gemini-38-flash': { reasoning: 90, code: 87, speed: 84, longContext: 97, vision: 40, toolReliability: 86, russian: 84 },
  'google-gemini-35-lite': { reasoning: 70, code: 67, speed: 95, longContext: 90, vision: 24, toolReliability: 68, russian: 80 },
  'demo-atelier': { reasoning: 70, code: 78, speed: 94, longContext: 72, vision: 0, toolReliability: 40, russian: 88 },
  'demo-sprinter': { reasoning: 79, code: 82, speed: 100, longContext: 60, vision: 0, toolReliability: 40, russian: 80 },
  'demo-critic': { reasoning: 86, code: 75, speed: 88, longContext: 65, vision: 0, toolReliability: 36, russian: 84 },
  'demo-verifier': { reasoning: 88, code: 55, speed: 90, longContext: 58, vision: 0, toolReliability: 30, russian: 82 },
};

export function capabilityOf(model: Pick<ModelDefinition, 'id' | 'scores' | 'speed' | 'tools'>): CapabilityProfile {
  const known = PROFILES[model.id];
  if (known) return known;
  return {
    reasoning: model.scores.reasoning,
    code: model.scores.code,
    speed: model.speed,
    longContext: model.scores.long_context,
    vision: 0,
    toolReliability: model.tools ? 50 : 10,
    russian: model.scores.translation,
  };
}

export function missingProfiles(ids: string[]): string[] {
  return ids.filter((id) => !PROFILES[id]);
}
