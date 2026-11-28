import { Bug, Check, FileCode2, GitCompareArrows, Trophy, X } from 'lucide-react';
import { Modal } from '../Modal';
import type { Branch, CodeProject } from '../../types';
import { compactNumber } from '../../lib/api';

export function CompareModal({
  open,
  onClose,
  project,
  onInspect,
  onPick,
  picking,
}: {
  open: boolean;
  onClose: () => void;
  project: CodeProject;
  onInspect: (branchId: string) => void;
  onPick: (branchId: string) => void;
  picking: string | null;
}) {
  const sorted = [...project.branches].sort((a, b) => b.score - a.score);
  return (
    <Modal
      open={open}
      onClose={onClose}
      wide
      title="Сравнение веток"
      subtitle="Режиссёр не склеивает ответы: он выбирает лучший самостоятельный результат по проверкам и ревью."
    >
      <div className="compare-grid">
        {sorted.map((branch, index) => (
          <CompareColumn
            key={branch.id}
            branch={branch}
            rank={index + 1}
            selected={branch.id === project.selectedBranchId}
            onInspect={() => onInspect(branch.id)}
            onPick={() => onPick(branch.id)}
            picking={picking === branch.id}
          />
        ))}
      </div>
      <p className="compare-note">
        <GitCompareArrows size={13} /> Score = статическая валидация + runtime sandbox + оценка независимого ревьюера.
        Итоговый выбор не меняет остальные ветки — их можно открыть и сравнить вручную.
      </p>
    </Modal>
  );
}

function CompareColumn({
  branch,
  rank,
  selected,
  onInspect,
  onPick,
  picking,
}: {
  branch: Branch;
  rank: number;
  selected: boolean;
  onInspect: () => void;
  onPick: () => void;
  picking: boolean;
}) {
  const valid = Boolean(branch.validation?.ok);
  return (
    <article
      className={`compare-column ${selected ? 'compare-column--selected' : ''}`}
      style={{ '--model-color': branch.modelColor } as React.CSSProperties}
    >
      <header className="compare-head">
        <span className="compare-rank">#{rank}</span>
        <span className="compare-model-dot" />
        <strong>{branch.modelLabel}</strong>
        {selected && <span className="compare-winner"><Trophy size={11} /> итог</span>}
      </header>

      <div className="compare-score">
        <span className="compare-score-value">{branch.score}</span>
        <div>
          <small>оценка режиссёра</small>
          <div className="score-bar"><i style={{ width: `${branch.score}%` }} /></div>
        </div>
      </div>

      <div className="compare-pills">
        <span className={valid ? 'pill pill--ok' : 'pill pill--bad'}>
          {valid ? <Check size={11} /> : <X size={11} />}
          {valid ? 'валидация' : 'есть ошибки'}
        </span>
        <span className="pill"><Bug size={11} /> ревью {branch.review?.score ?? '—'}</span>
        <span className="pill">{compactNumber(branch.usage.outputTokens)} ток.</span>
      </div>

      <div className="compare-files">
        {branch.files.length === 0 && <span className="muted">Нет файлов</span>}
        {branch.files.map((file) => (
          <span key={file.path}><FileCode2 size={12} /> {file.path}<i>+{file.additions}</i></span>
        ))}
      </div>

      {branch.validation && branch.validation.errors.length > 0 && (
        <div className="compare-issues">
          <b>Ошибки</b>
          {branch.validation.errors.slice(0, 3).map((error) => <p key={error}>{error}</p>)}
        </div>
      )}

      {branch.review && (
        <div className="compare-review">
          <b>{branch.review.summary}</b>
          {branch.review.bugs.length > 0 && (
            <div className="compare-issues">
              {branch.review.bugs.slice(0, 3).map((bug) => <p key={bug}>• {bug}</p>)}
            </div>
          )}
          {branch.review.suggestions.slice(0, 2).map((suggestion) => <p key={suggestion} className="compare-suggestion">↗ {suggestion}</p>)}
        </div>
      )}

      {branch.error && <div className="compare-issues compare-issues--error">{branch.error}</div>}

      <div className="compare-actions">
        <button className="btn btn--ghost btn--small" onClick={onInspect}>Открыть код</button>
        <button className="btn btn--accent btn--small" onClick={onPick} disabled={Boolean(picking) || selected}>
          {picking ? <span className="mini-spinner" /> : <Trophy size={12} />}
          {selected ? 'Финальная' : 'Выбрать'}
        </button>
      </div>
    </article>
  );
}
