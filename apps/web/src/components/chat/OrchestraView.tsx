import { useState } from 'react';
import type { AgentSource, ArtifactView, PlanStepView, WorkerView } from '../../types';
import { safeHref } from '../../lib/safeHref';

export function plainPreview(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/(^|\s)>\s?/g, '$1')
    .replace(/[*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function PreviewText({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const plain = plainPreview(text);
  if (!plain) return null;
  return (
    <button type="button" className={`worker-preview ${open ? 'worker-preview--open' : ''}`} onClick={() => setOpen((value) => !value)}>
      {plain}
    </button>
  );
}

function mark(status: string): string {
  if (status === 'done') return '✓';
  if (status === 'active') return '…';
  if (status === 'failed') return '!';
  if (status === 'skipped') return '–';
  return '○';
}

export function PlanList({ steps, reason, open }: { steps: PlanStepView[]; reason?: string; open?: boolean }) {
  if (steps.length === 0) return null;
  return (
    <details className="plan-card" open={open}>
      <summary>План · {steps.filter((step) => step.status === 'done').length}/{steps.length}</summary>
      {reason && <p>{reason}</p>}
      <ol>
        {steps.map((step) => (
          <li key={step.id} data-status={step.status}>
            <span>{mark(step.status)}</span>
            <strong>{step.title}</strong>
            {step.modelLabel && (
              <small>
                <i style={{ background: step.modelColor || 'var(--faint)' }} />
                {step.modelLabel}
              </small>
            )}
          </li>
        ))}
      </ol>
    </details>
  );
}

export function ActivityTimeline({ workers, open }: { workers: WorkerView[]; open?: boolean }) {
  if (workers.length === 0) return null;
  return (
    <details className="activity-card" open={open}>
      <summary>Ход работы · {workers.length}</summary>
      {workers.map((worker) => (
        <section key={worker.stepId}>
          <header>
            <i style={{ background: worker.modelColor || 'var(--accent)' }} />
            <strong>{worker.modelLabel || 'модель'}</strong>
            <span>{worker.title}</span>
          </header>
          {worker.tools.map((tool) => (
            <p key={tool.id}>{tool.summary}{tool.href && safeHref(tool.href) ? ` · ${tool.href}` : ''}</p>
          ))}
          <PreviewText text={worker.preview} />
        </section>
      ))}
    </details>
  );
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return url;
  }
}

export function OpenChips({
  sourceCount,
  hasArtifact,
  onSources,
  onArtifact,
}: {
  sourceCount: number;
  hasArtifact: boolean;
  onSources: () => void;
  onArtifact: () => void;
}) {
  if (sourceCount === 0 && !hasArtifact) return null;
  return (
    <div className="open-chips">
      {sourceCount > 0 && (
        <button type="button" onClick={onSources}>
          Источники · {sourceCount}
        </button>
      )}
      {hasArtifact && (
        <button type="button" onClick={onArtifact}>
          Материал
        </button>
      )}
    </div>
  );
}

export function SourceList({ sources }: { sources: AgentSource[] }) {
  const links = sources.flatMap((source) => {
    const href = safeHref(source.url);
    return href ? [{ ...source, href }] : [];
  });
  if (links.length === 0) return null;
  return (
    <div className="source-list">
      {links.map((source) => (
        <a key={source.href} href={source.href} target="_blank" rel="noreferrer">
          <img
            src={`https://www.google.com/s2/favicons?domain=${encodeURIComponent(hostOf(source.href))}&sz=32`}
            alt=""
            width={14}
            height={14}
          />
          <span>{source.title || hostOf(source.href)}</span>
          <small>{hostOf(source.href)}</small>
        </a>
      ))}
    </div>
  );
}

export function ArtifactPanel({
  artifacts,
  sources,
  mode,
  onClose,
  onMode,
}: {
  artifacts: ArtifactView[];
  sources: AgentSource[];
  mode: 'artifact' | 'sources';
  onClose: () => void;
  onMode: (mode: 'artifact' | 'sources') => void;
}) {
  const [index, setIndex] = useState(0);
  const artifact = artifacts[Math.min(index, Math.max(0, artifacts.length - 1))];
  return (
    <aside className="side-panel" aria-label={mode === 'sources' ? 'Источники' : 'Материал'}>
      <header>
        <div>
          {artifacts.length > 0 && (
            <button type="button" className={mode === 'artifact' ? 'active' : ''} onClick={() => onMode('artifact')}>Материал</button>
          )}
          {sources.length > 0 && (
            <button type="button" className={mode === 'sources' ? 'active' : ''} onClick={() => onMode('sources')}>Источники</button>
          )}
        </div>
        <button type="button" onClick={onClose} aria-label="Закрыть панель">Закрыть</button>
      </header>
      {mode === 'sources' || !artifact ? (
        <SourceList sources={sources} />
      ) : (
        <div className="artifact-body">
          {artifacts.length > 1 && (
            <div className="artifact-tabs">
              {artifacts.map((item, itemIndex) => (
                <button key={item.id} type="button" className={itemIndex === index ? 'active' : ''} onClick={() => setIndex(itemIndex)}>
                  {item.title}
                </button>
              ))}
            </div>
          )}
          <p>{artifact.language}</p>
          <pre><code>{artifact.content}</code></pre>
        </div>
      )}
    </aside>
  );
}
