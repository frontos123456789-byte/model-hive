import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Copy,
  Download,
  ExternalLink,
  LayoutGrid,
  Monitor,
  Play,
  RefreshCw,
  Server,
  Smartphone,
  Square,
  Tablet,
  Terminal,
} from 'lucide-react';
import { api } from '../../lib/api';
import type { Branch, CodeProject, SandboxCapabilities, SandboxState } from '../../types';
import { CrewZone, LiveFrame, TeamZone } from './LiveFrame';
import { buildStaticDocument } from '../../lib/livePreview';

type Viewport = 'desktop' | 'tablet' | 'mobile';

const VIRTUAL_WIDTH: Record<Viewport, number> = { desktop: 1280, tablet: 820, mobile: 390 };

function isLive(branch: Branch): boolean {
  const streaming = ['writing', 'repairing'].includes(branch.status);
  return streaming || (branch.files.length === 0 && Boolean(branch.liveFiles?.length) && branch.status !== 'failed');
}

export function PreviewPane({
  projectId,
  project,
  branch: selectedBranch,
  allBranches,
  capabilities,
  onCopyFile,
}: {
  projectId: string;
  project?: CodeProject;
  branch: Branch | null;
  allBranches: Branch[];
  capabilities: SandboxCapabilities | null;
  onCopyFile?: (text: string) => void;
}) {
  // Crew/team: the one site is the merged result; agent layers (app.js, styles.css…)
  // are not pages, so the preview always shows the result once it exists.
  const mergedResult = project?.teamResultBranchId
    ? project.branches.find((entry) => entry.id === project.teamResultBranchId)
    : undefined;
  const branch =
    (project?.mode === 'crew' || project?.mode === 'team') && mergedResult && mergedResult.files.length > 0
      ? mergedResult
      : selectedBranch;
  const [viewport, setViewport] = useState<Viewport>('desktop');
  const [reload, setReload] = useState(0);
  const [sandbox, setSandbox] = useState<SandboxState>({ status: 'idle' });
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showLogs, setShowLogs] = useState(false);

  useEffect(() => {
    setSandbox({ status: 'idle' });
    setError(null);
    setShowLogs(false);
    if (!branch || branch.kind !== 'node') return;
    let cancelled = false;
    api<{ sandbox: SandboxState }>(
      `/api/code/projects/${projectId}/branches/${branch.id}/preview/status`,
    )
      .then((result) => {
        if (!cancelled) setSandbox(result.sandbox);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [branch?.id, branch?.kind, projectId]);

  // Branches whose page is being streamed right now (or has a draft but no final files yet).
  const liveBranches = useMemo(() => allBranches.filter(isLive), [allBranches]);
  const [layout, setLayout] = useState<'all' | 'single'>('all');

  // Team mode: one shared zone until the merged site exists.
  const teamResult = project?.teamResultBranchId
    ? project.branches.find((entry) => entry.id === project.teamResultBranchId)
    : undefined;
  const scripted = Boolean(project?.crew || project?.team);
  if ((project?.mode === 'team' || project?.mode === 'crew') && scripted && !(teamResult && teamResult.files.length > 0)) {
    const writingCount = project.branches.filter((entry) => ['writing', 'repairing'].includes(entry.status)).length;
    const crewStage = project.crew?.stage ?? 'lobby';
    const title =
      project.mode === 'crew'
        ? crewStage === 'lobby' || crewStage === 'contract'
          ? 'песочница · обсуждаем роли'
          : 'один холст · у каждого своя роль'
        : project.team
          ? `один сайт · ${project.team.sections.length} блока`
          : 'общая рабочая зона';
    return (
      <section className="preview-pane">
        <div className="preview-head">
          <div className="preview-title">
            <span className="eyebrow">{project.mode === 'crew' ? 'Команда' : 'Сборка'}</span>
            <strong>{title}</strong>
          </div>
          <div className="preview-actions">
            <div className="viewport-switcher" role="group" aria-label="Размер превью">
              <button className={viewport === 'desktop' ? 'active' : ''} onClick={() => setViewport('desktop')} aria-label="Компьютер">
                <Monitor size={14} />
              </button>
              <button className={viewport === 'tablet' ? 'active' : ''} onClick={() => setViewport('tablet')} aria-label="Планшет">
                <Tablet size={14} />
              </button>
              <button className={viewport === 'mobile' ? 'active' : ''} onClick={() => setViewport('mobile')} aria-label="Телефон">
                <Smartphone size={14} />
              </button>
            </div>
          </div>
        </div>
        <div className="browser-chrome">
          <span className="browser-dots"><i /><i /><i /></span>
          <span className="browser-url">modelhive://team/{project.team?.name ?? 'zone'}</span>
          <span className="browser-lock browser-lock--on">{writingCount > 0 ? `${writingCount} пишут` : 'живой'}</span>
        </div>
        <div className={`preview-stage preview-stage--${viewport}`}>
          <div className="preview-frame-wrap preview-frame-wrap--team">
            {project.mode === 'crew' ? (
              <CrewZone project={project} virtualWidth={VIRTUAL_WIDTH[viewport]} />
            ) : (
              <TeamZone project={project} virtualWidth={VIRTUAL_WIDTH[viewport]} />
            )}
          </div>
        </div>
        <div className="preview-foot">
          <div className="preview-security">
            <span className="security-dot" />
            <span>iframe sandbox · CSP: connect-src none · JS включится после сборки</span>
          </div>
          <span className="preview-mode">{project.phase}</span>
        </div>
      </section>
    );
  }

  if (!branch) {
    return (
      <section className="preview-pane">
        <div className="pane-placeholder">
          <Monitor size={22} />
          <p>Выберите ветку, чтобы увидеть превью.</p>
        </div>
      </section>
    );
  }

  const ready = branch.files.length > 0 && branch.status !== 'repairing';
  const isStatic = branch.kind === 'static';
  // Self-contained document (no request, no cookie): works the same in every browser.
  const staticDoc = ready && isStatic ? buildStaticDocument(branch.files, branch.entry) : null;
  const showLive = isLive(branch) || (!ready && branch.status !== 'failed');
  const showGrid = showLive && layout === 'all' && liveBranches.length > 1;
  const virtualWidth = VIRTUAL_WIDTH[viewport];
  const src = isStatic
    ? branch.previewPath
      ? `${branch.previewPath}?v=${reload}`
      : `/api/preview/static/${projectId}/${branch.id}/${branch.entry}?v=${reload}`
    : sandbox.status === 'running' && sandbox.url
      ? `${sandbox.url}?v=${reload}`
      : null;

  const startServer = async () => {
    setStarting(true);
    setError(null);
    try {
      const result = await api<{ sandbox: SandboxState }>(
        `/api/code/projects/${projectId}/branches/${branch.id}/preview/start`,
        { method: 'POST', body: JSON.stringify({}) },
      );
      setSandbox(result.sandbox);
    } catch (startError) {
      setError(startError instanceof Error ? startError.message : 'Sandbox не запустился');
    } finally {
      setStarting(false);
    }
  };

  const stopServer = async () => {
    try {
      await api(`/api/code/projects/${projectId}/branches/${branch.id}/preview/stop`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
    } finally {
      setSandbox({ status: 'idle' });
    }
  };

  return (
    <section className="preview-pane">
      <div className="preview-head">
        <div className="preview-title">
          <span className="eyebrow">{showLive ? 'Живая сборка' : 'Превью'}</span>
          <strong>{showLive ? 'сборка из потока токенов' : branch.kind === 'node' ? 'server sandbox' : 'sandboxed html'}</strong>
        </div>
        <div className="preview-actions">
          {showLive && liveBranches.length > 1 && (
            <div className="viewport-switcher" role="group" aria-label="Раскладка живого превью">
              <button className={layout === 'all' ? 'active' : ''} onClick={() => setLayout('all')} title="Все модели">
                <LayoutGrid size={14} />
              </button>
              <button className={layout === 'single' ? 'active' : ''} onClick={() => setLayout('single')} title="Только выбранная ветка">
                <Square size={13} />
              </button>
            </div>
          )}
          <div className="viewport-switcher" role="group" aria-label="Размер превью">
            <button className={viewport === 'desktop' ? 'active' : ''} onClick={() => setViewport('desktop')} aria-label="Компьютер">
              <Monitor size={14} />
            </button>
            <button className={viewport === 'tablet' ? 'active' : ''} onClick={() => setViewport('tablet')} aria-label="Планшет">
              <Tablet size={14} />
            </button>
            <button className={viewport === 'mobile' ? 'active' : ''} onClick={() => setViewport('mobile')} aria-label="Телефон">
              <Smartphone size={14} />
            </button>
          </div>
          <button className="icon-button" onClick={() => setReload((value) => value + 1)} title="Перезагрузить превью" aria-label="Перезагрузить превью">
            <RefreshCw size={14} />
          </button>
          {onCopyFile && branch.files.length > 0 && (
            <button
              className="icon-button"
              type="button"
              aria-label="Скопировать файл"
              title="Скопировать файл"
              onClick={() => {
                const file = branch.files.find((entry) => entry.path === branch.entry) ?? branch.files[0];
                if (file) onCopyFile(file.content);
              }}
            >
              <Copy size={14} />
            </button>
          )}
          {branch.files.length > 0 && (
            <a className="icon-button" href={`/api/code/projects/${projectId}/archive`} title="Скачать архив" aria-label="Скачать архив">
              <Download size={14} />
            </a>
          )}
          {src && (
            <a className="icon-button" href={src} target="_blank" rel="noreferrer" title="Открыть в новой вкладке">
              <ExternalLink size={14} />
            </a>
          )}
        </div>
      </div>

      <div className="browser-chrome">
        <span className="browser-dots"><i /><i /><i /></span>
        <span className="browser-url">
          {showLive ? 'modelhive://live/stream' : isStatic ? 'modelhive://sandbox/html' : sandbox.url ?? 'modelhive://sandbox/server'}
        </span>
        <span className={`browser-lock ${src || showLive ? 'browser-lock--on' : ''}`}>
          {showLive ? 'живой' : isStatic ? 'кадр' : sandbox.status}
        </span>
      </div>

      <div className={`preview-stage preview-stage--${showGrid ? 'grid' : viewport}`}>
        {showGrid ? (
          <div className="live-grid">
            {liveBranches.map((entry) => (
              <LiveFrame key={entry.id} branch={entry} virtualWidth={virtualWidth} compact />
            ))}
          </div>
        ) : showLive ? (
          <div className="preview-frame-wrap">
            <LiveFrame key={branch.id} branch={branch} virtualWidth={virtualWidth} />
          </div>
        ) : (
        <div className="preview-frame-wrap">
          {ready && isStatic && staticDoc === null ? (
            <div className="server-start-card">
              <span className="server-glyph"><Terminal size={26} /></span>
              <h3>У этой ветки нет страницы</h3>
              <p>
                Точка входа — {branch.entry}. Это слой одного агента, а не готовый сайт: откройте его файлы в
                редакторе слева.
              </p>
            </div>
          ) : ready && isStatic && staticDoc ? (
            <iframe
              key={`${branch.id}-${reload}`}
              className="preview-frame"
              srcDoc={staticDoc}
              title={`Превью ${branch.modelLabel}`}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              loading="eager"
            />
          ) : ready && src ? (
            <iframe
              key={`${branch.id}-${src}-${reload}`}
              className="preview-frame"
              src={src}
              title={`Превью ${branch.modelLabel}`}
              sandbox="allow-scripts"
              referrerPolicy="no-referrer"
              loading="eager"
            />
          ) : branch.kind === 'node' && sandbox.status === 'idle' ? (
            <div className="server-start-card">
              <span className="server-glyph"><Server size={26} /></span>
              <h3>Серверный проект</h3>
              <p>
                Запуск в изолированном дочернем процессе: Node permission model, чистый env, лимит памяти,
                блокировка исходящей сети и проброс локального порта.
              </p>
              <button className="btn btn--accent" onClick={() => void startServer()} disabled={starting}>
                {starting ? <span className="mini-spinner" /> : <Play size={14} fill="currentColor" />}
                {starting ? 'Поднимаем sandbox…' : 'Запустить сервер'}
              </button>
              {capabilities && <small>{capabilities.note}</small>}
            </div>
          ) : branch.kind === 'node' && sandbox.status === 'failed' ? (
            <div className="server-start-card server-start-card--error">
              <span className="server-glyph"><Terminal size={26} /></span>
              <h3>Песочница не поднялась</h3>
              <p>{sandbox.error ?? error ?? 'Неизвестная ошибка запуска'}</p>
              <button className="btn btn--ghost" onClick={() => void startServer()}>
                <RefreshCw size={14} /> Попробовать снова
              </button>
            </div>
          ) : (
            <div className="preview-generating">
              <div className="preview-generating-copy">
                <strong>{branch.modelLabel}</strong>
                <p>{branch.error ?? branch.detail}</p>
              </div>
            </div>
          )}
        </div>
        )}
      </div>

      <div className="preview-foot">
        <div className="preview-security">
          <span className="security-dot" />
          <span>
            {isStatic ? 'iframe sandbox · CSP: connect-src none' : 'process sandbox · outbound сети заблокирован'}
          </span>
        </div>
        {branch.kind === 'node' && sandbox.status === 'running' ? (
          <div className="preview-foot-actions">
            <button className="text-button" onClick={() => setShowLogs((value) => !value)}>
              <Terminal size={12} /> logs
            </button>
            <button className="text-button" onClick={() => void stopServer()}>
              <Square size={11} /> stop
            </button>
          </div>
        ) : (
          <span className="preview-mode">{branch.kind === 'node' ? 'port forward' : 'no same-origin'}</span>
        )}
      </div>

      {(error || (showLogs && Boolean(sandbox.logs?.length))) && (
        <div className="sandbox-logs">
          {error && <p className="sandbox-error">{error}</p>}
          {showLogs && sandbox.logs?.slice(-30).map((line, index) => <code key={`${line}-${index}`}>{line}</code>)}
        </div>
      )}

      {branch.validation?.checks.find((check) => check.name === 'runtime') && (
        <div className="runtime-proof">
          <ArrowUpRight size={12} />
          <span>{branch.validation.checks.find((check) => check.name === 'runtime')?.detail}</span>
        </div>
      )}
    </section>
  );
}
