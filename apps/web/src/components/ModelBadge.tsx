import type { TaskKind } from '../types';

const TASK_LABELS: Record<TaskKind, string> = {
  code: 'код',
  chat: 'чат',
  reasoning: 'рассуждение',
  long_context: 'длинный контекст',
  translation: 'перевод',
};

export function ModelBadge({
  label,
  color,
  task,
  switches = 0,
  demo,
  compact = false,
}: {
  label: string;
  color: string;
  task?: TaskKind | null;
  switches?: number;
  demo?: boolean;
  compact?: boolean;
}) {
  return (
    <span className={`model-badge ${compact ? 'model-badge--compact' : ''}`}>
      <span className="model-badge-dot" style={{ background: color, boxShadow: `0 0 10px ${color}66` }} />
      <span className="model-badge-label">{label}</span>
      {demo && <span className="model-badge-demo">demo</span>}
      {task && <span className="model-badge-task">{TASK_LABELS[task]}</span>}
      {switches > 0 && <span className="model-badge-fallback">fallback ×{switches}</span>}
    </span>
  );
}

export function TaskLabel({ task }: { task: TaskKind }) {
  return <span className="task-label">{TASK_LABELS[task]}</span>;
}
