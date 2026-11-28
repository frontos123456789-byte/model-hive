import { z } from 'zod';

export const MAX_WORKERS = 6;

const stepSchema = z.object({
  id: z.string().min(1).max(40),
  title: z.string().min(1).max(120),
  kind: z.enum(['answer', 'research', 'code', 'critique', 'merge']),
  modelId: z.string().max(80).nullable().optional(),
  parallelGroup: z.string().max(40).nullable().optional(),
  brief: z.string().min(1).max(4_000),
  needsTools: z.boolean().optional(),
});

const planSchema = z.object({
  strategy: z.enum(['direct', 'agent', 'team']),
  reason: z.string().min(1).max(400),
  steps: z.array(stepSchema).min(1).max(12),
});

export type PlanStep = z.infer<typeof stepSchema> & { needsTools: boolean; parallelGroup: string | null; modelId: string | null };
export type OrchestraPlan = {
  strategy: 'direct' | 'agent' | 'team';
  reason: string;
  steps: PlanStep[];
};

export type PlanIssue = { ok: false; error: string };
export type PlanOk = { ok: true; plan: OrchestraPlan };

function extractJson(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/);
  const body = fenced?.[1] ?? trimmed;
  const start = body.indexOf('{');
  const end = body.lastIndexOf('}');
  if (start < 0 || end <= start) throw new Error('В ответе нет JSON');
  return JSON.parse(body.slice(start, end + 1)) as unknown;
}

/**
 * Accept a planner reply only when it matches the schema.
 * The planner chooses how many workers; we only cap the number.
 */
export function parsePlan(raw: string, allowedModelIds: Set<string>): PlanOk | PlanIssue {
  let value: unknown;
  try {
    value = extractJson(raw);
  } catch {
    return { ok: false, error: 'План не разобрать как JSON' };
  }
  const parsed = planSchema.safeParse(value);
  if (!parsed.success) return { ok: false, error: 'План не совпал со схемой' };

  const steps: PlanStep[] = [];
  const seen = new Set<string>();
  for (const step of parsed.data.steps) {
    const id = step.id.replace(/[^\w-]/g, '').slice(0, 40) || `s${steps.length + 1}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const modelId = step.modelId && allowedModelIds.has(step.modelId) ? step.modelId : null;
    steps.push({
      ...step,
      id,
      modelId,
      parallelGroup: step.parallelGroup?.trim() || null,
      needsTools: Boolean(step.needsTools),
    });
  }
  if (steps.length === 0) return { ok: false, error: 'В плане нет шагов' };

  const work = steps.filter((step) => step.kind !== 'merge' && step.kind !== 'critique');
  if (work.length > MAX_WORKERS) {
    const keep = new Set(work.slice(0, MAX_WORKERS).map((step) => step.id));
    const trimmed = steps.filter((step) => step.kind === 'merge' || step.kind === 'critique' || keep.has(step.id));
    return { ok: true, plan: { strategy: parsed.data.strategy, reason: parsed.data.reason, steps: trimmed } };
  }
  if (parsed.data.strategy === 'direct') {
    const first = steps.find((step) => step.kind === 'answer') ?? steps[0];
    if (!first) return { ok: false, error: 'В плане нет шагов' };
    return {
      ok: true,
      plan: {
        strategy: 'direct',
        reason: parsed.data.reason,
        steps: [{ ...first, kind: 'answer', needsTools: false, parallelGroup: null }],
      },
    };
  }
  return { ok: true, plan: { strategy: parsed.data.strategy, reason: parsed.data.reason, steps } };
}

/** Groups that run one after another. Steps sharing a parallelGroup run together. */
export function stepGroups(plan: OrchestraPlan): PlanStep[][] {
  const groups: PlanStep[][] = [];
  const open = new Map<string, PlanStep[]>();
  for (const step of plan.steps) {
    if (step.kind === 'critique' || step.kind === 'merge' || !step.parallelGroup) {
      groups.push([step]);
      continue;
    }
    const existing = open.get(step.parallelGroup);
    if (existing) existing.push(step);
    else {
      const bucket = [step];
      open.set(step.parallelGroup, bucket);
      groups.push(bucket);
    }
  }
  return groups;
}
