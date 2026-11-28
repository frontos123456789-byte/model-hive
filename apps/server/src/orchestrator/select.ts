import type { ModelDefinition, ModelPublic } from '../types.js';
import { capabilityOf, type CapabilityProfile } from '../models/capabilities.js';
import type { PlanStep } from './plan.js';

export interface Candidate {
  model: ModelDefinition;
  live: ModelPublic;
  profile: CapabilityProfile;
}

export interface LearnedStats {
  successes: number;
  failures: number;
  latencyEmaMs: number | null;
}

export function scoreCandidate(candidate: Candidate, kind: PlanStep['kind'], stats?: LearnedStats): number {
  const profile = candidate.profile;
  const base =
    kind === 'code'
      ? profile.code * 2 + profile.toolReliability
      : kind === 'research'
        ? profile.reasoning * 1.4 + profile.russian + profile.toolReliability * 0.6
        : kind === 'critique'
          ? profile.reasoning * 2 + profile.russian * 0.4
          : profile.russian * 1.2 + profile.speed * 0.6 + profile.reasoning * 0.4;
  const attempts = (stats?.successes ?? 0) + (stats?.failures ?? 0);
  const successRate = attempts === 0 ? 0.7 : (stats?.successes ?? 0) / attempts;
  const latencyPenalty = (stats?.latencyEmaMs ?? 0) > 12_000 ? 12 : 0;
  const healthPenalty = candidate.live.health === 'ready' ? 0 : 40;
  return base + successRate * 18 - latencyPenalty - healthPenalty;
}

/** Pick the best available model for a step. The planner's choice wins when it is still healthy. */
export function chooseModel(
  step: PlanStep,
  candidates: Candidate[],
  statsOf: (id: string) => LearnedStats | undefined,
  exclude: Set<string> = new Set(),
): Candidate | null {
  const usable = candidates.filter(
    (candidate) =>
      !exclude.has(candidate.model.id) &&
      candidate.live.providerConfigured &&
      (candidate.live.health === 'ready' || candidate.live.health === 'cooling') &&
      (!step.needsTools || candidate.model.tools),
  );
  const preferred = step.modelId ? usable.find((candidate) => candidate.model.id === step.modelId && candidate.live.health === 'ready') : undefined;
  if (preferred) return preferred;
  const ranked = [...usable].sort(
    (a, b) => scoreCandidate(b, step.kind, statsOf(b.model.id)) - scoreCandidate(a, step.kind, statsOf(a.model.id)),
  );
  return ranked.find((candidate) => candidate.live.health === 'ready') ?? ranked[0] ?? null;
}

export function toCandidate(model: ModelDefinition, live: ModelPublic): Candidate {
  return { model, live, profile: capabilityOf(model) };
}
