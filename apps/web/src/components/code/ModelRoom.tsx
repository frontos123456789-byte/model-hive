import {
  Activity,
  Bug,
  Check,
  CircleDot,
  GitBranch,
  Hammer,
  ScanSearch,
  Sparkles,
  Terminal,
  Trophy,
} from 'lucide-react';
import type { Branch, BranchStatus, CodeProject, ModelActivity } from '../../types';
import { compactNumber, timeOnly } from '../../lib/api';

const STATUS_LABEL: Record<BranchStatus, string> = {
  queued: 'в очереди',
  writing: 'пишет',
  validating: 'проверка',
  reviewing: 'ревью',
  repairing: 'доработка',
  ready: 'готово',
  failed: 'ошибка',
  selected: 'выбрана',
};

const TONE_CLASS: Record<NonNullable<ModelActivity['tone']>, string> = {
  neutral: '',
  success: 'activity--success',
  warn: 'activity--warn',
  error: 'activity--error',
  info: 'activity--info',
};

function stageState(project: CodeProject) {
  const branches = project.branches;
  const anyWriting = branches.some((branch) => ['writing', 'repairing'].includes(branch.status));
  const validating = branches.some((branch) => branch.status === 'validating');
  const reviewing = branches.some((branch) => branch.status === 'reviewing');
  const done = ['done', 'failed', 'cancelled'].includes(project.status);
  return [
    { key: 'select', label: 'команда', icon: Sparkles, active: false, done: branches.length > 0 },
    { key: 'write', label: 'код', icon: Hammer, active: anyWriting, done: branches.every((branch) => branch.files.length > 0) },
    { key: 'check', label: 'проверка', icon: ScanSearch, active: validating, done: branches.every((branch) => Boolean(branch.validation)) },
    { key: 'review', label: 'ревью', icon: Bug, active: reviewing, done: branches.every((branch) => Boolean(branch.review)) },
    { key: 'pick', label: 'выбор', icon: Trophy, active: false, done },
  ];
}

export function ModelRoom({
  project,
  activeBranchId,
  onSelectBranch,
  connected,
}: {
  project: CodeProject;
  activeBranchId: string | null;
  onSelectBranch: (id: string) => void;
  connected: boolean;
}) {
  const stages = stageState(project);
  const selected = project.branches.find((branch) => branch.status === 'selected' || branch.id === project.selectedBranchId);
  const activityFeed = project.branches
    .flatMap((branch) => branch.activity.map((item) => ({ ...item, branch })))
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, 18);

  return (
    <aside className="model-room">
      <div className="room-head">
        <div>
          <span className="eyebrow"><GitBranch size={12} /> Комната режиссёра</span>
          <h2>Ветки</h2>
        </div>
        <span className={`connection ${connected ? 'connection--live' : ''}`}>
          <i />
          {connected ? 'живой' : '…'}
        </span>
      </div>

      <div className={`room-phase room-phase--${project.status}`} key={project.phase}>
        <span className="phase-spark" />
        <p>{project.phase}</p>
        {project.status === 'generating' && <span className="phase-scan" />}
      </div>

      <div className="stage-strip" aria-label="Этапы режиссёра">
        {stages.map((stage, index) => (
          <div key={stage.key} className={`stage ${stage.active ? 'stage--active' : ''} ${stage.done ? 'stage--done' : ''}`}>
            <span className="stage-icon"><stage.icon size={12} /></span>
            <small>{stage.label}</small>
            {index < stages.length - 1 && <i className="stage-connector" />}
          </div>
        ))}
      </div>

      <div className="branch-list">
        {project.branches.map((branch, index) => (
          <BranchCard
            key={branch.id}
            branch={branch}
            index={index}
            active={branch.id === activeBranchId}
            selected={Boolean(selected && selected.id === branch.id)}
            onSelect={() => onSelectBranch(branch.id)}
          />
        ))}
      </div>

      <div className="activity-panel">
        <div className="activity-head">
          <span><Activity size={13} /> Лента событий</span>
          <small>{activityFeed.length ? 'реальный поток' : 'ждём событий'}</small>
        </div>
        <div className="activity-list">
          {activityFeed.length === 0 && (
            <div className="activity-empty">
              <Terminal size={16} />
              <span>События моделей, диффы и проверки появятся здесь.</span>
            </div>
          )}
          {activityFeed.map((item) => (
            <div key={`${item.branch.id}-${item.id}`} className={`activity-item ${TONE_CLASS[item.tone ?? 'neutral']}`}>
              <span className="activity-dot" style={{ background: item.branch.modelColor }} />
              <div>
                <small>
                  {item.branch.modelLabel}
                  <time>{timeOnly(item.at)}</time>
                </small>
                <p>{item.text}</p>
              </div>
            </div>
          ))}
        </div>
      </div>
    </aside>
  );
}

function BranchCard({
  branch,
  index,
  active,
  selected,
  onSelect,
}: {
  branch: Branch;
  index: number;
  active: boolean;
  selected: boolean;
  onSelect: () => void;
}) {
  const busy = ['writing', 'validating', 'reviewing', 'repairing'].includes(branch.status);
  const activity = branch.activity.slice(-4).reverse();
  return (
    <button
      className={`branch-card ${active ? 'branch-card--active' : ''} ${selected ? 'branch-card--selected' : ''} branch-card--${branch.status}`}
      onClick={onSelect}
      style={{ '--model-color': branch.modelColor, '--delay': `${index * 60}ms` } as React.CSSProperties}
    >
      <div className="branch-card-head">
        <span className={`branch-model-dot ${busy ? 'branch-model-dot--busy' : ''}`} style={{ background: branch.modelColor }} />
        <span className="branch-model-name">{branch.modelLabel}</span>
        {selected && <span className="branch-winner"><Trophy size={10} /> winner</span>}
        <span className={`branch-state branch-state--${branch.status}`}>
          {busy && <span className="mini-spinner" />}
          {STATUS_LABEL[branch.status]}
        </span>
      </div>

      {branch.status === 'queued' ? (
        <div className="branch-queued"><CircleDot size={12} /> ждёт свободный слот</div>
      ) : (
        <div className="branch-status-line" key={`${branch.detail}-${branch.status}`}>
          <span className="cursor-mark" style={{ background: branch.modelColor }} />
          <span>{branch.detail}</span>
        </div>
      )}

      {branch.activeFile && busy && (
        <div className="branch-file-live">
          <span className="file-pill">{branch.activeFile}</span>
          <span>строка {branch.activeLine ?? 1}</span>
          <span>{compactNumber(branch.tokens)} ток.</span>
        </div>
      )}

      {branch.files.length > 0 && !busy && (
        <div className="branch-meta-grid">
          <span>{branch.files.length} файлов</span>
          <span>{compactNumber(branch.usage.outputTokens)} ток.</span>
          <span>{branch.validation?.ok ? <><Check size={10} /> valid</> : branch.validation ? 'есть ошибки' : '—'}</span>
          <span>score {branch.score}</span>
        </div>
      )}

      {branch.review && (
        <div className="branch-review">
          <span>review {branch.review.score}</span>
          <span className={branch.review.bugs.length ? 'review-bugs' : 'review-clean'}>
            {branch.review.bugs.length ? `${branch.review.bugs.length} баг.` : 'clean'}
          </span>
        </div>
      )}

      {activity.length > 0 && (
        <div className="branch-activity">
          {activity.map((item) => (
            <div key={item.id} className={`branch-activity-row ${TONE_CLASS[item.tone ?? 'neutral']}`}>
              <i>{timeOnly(item.at).slice(0, 5)}</i>
              <span>{item.text}</span>
            </div>
          ))}
        </div>
      )}

      {branch.error && <div className="branch-error">{branch.error}</div>}
    </button>
  );
}
