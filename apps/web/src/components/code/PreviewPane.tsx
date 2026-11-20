import { useEffect, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  ExternalLink,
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
import type { Branch, SandboxCapabilities, SandboxState } from '../../types';

type Viewport = 'desktop' | 'tablet' | 'mobile';

export function PreviewPane({
  projectId,
  branch,
  allBranches,
  capabilities,
}: {
  projectId: string;
  branch: Branch | null;
  allBranches: Branch[];
  capabilities: SandboxCapabilities | null;
}) {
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

  const writers = useMemo(
    () =>
      allBranches
        .filter((entry) => ['writing', 'repairing', 'validating'].includes(entry.status) && entry.activeFile)
        .slice(0, 3),
    [allBranches],
  );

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

  const ready = branch.files.length > 0;
  const isStatic = branch.kind === 'static';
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
          <span className="eyebrow">PREVIEW</span>
          <strong>{branch.kind === 'node' ? 'server sandbox' : 'sandboxed html'}</strong>
        </div>
        <div className="preview-actions">
          <div className="viewport-switcher" role="group" aria-label="Размер превью">
            <button className={viewport === 'desktop' ? 'active' : ''} onClick={() => setViewport('desktop')} aria-label="Desktop">
              <Monitor size={14} />
            </button>
            <button className={viewport === 'tablet' ? 'active' : ''} onClick={() => setViewport('tablet')} aria-label="Tablet">
              <Tablet size={14} />
            </button>
            <button className={viewport === 'mobile' ? 'active' : ''} onClick={() => setViewport('mobile')} aria-label="Mobile">
              <Smartphone size={14} />
            </button>
          </div>
          <button className="icon-button" onClick={() => setReload((value) => value + 1)} title="Перезагрузить превью">
            <RefreshCw size={14} />
          </button>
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
          {isStatic ? 'modelhive://sandbox/html' : sandbox.url ?? 'modelhive://sandbox/server'}
        </span>
        <span className={`browser-lock ${src ? 'browser-lock--on' : ''}`}>{isStatic ? 'iframe' : sandbox.status}</span>
      </div>

      <div className={`preview-stage preview-stage--${viewport}`}>
        <div className="preview-frame-wrap">
          {ready && src ? (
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
              <h3>Sandbox не поднялся</h3>
              <p>{sandbox.error ?? error ?? 'Неизвестная ошибка запуска'}</p>
              <button className="btn btn--ghost" onClick={() => void startServer()}>
                <RefreshCw size={14} /> Попробовать снова
              </button>
            </div>
          ) : (
            <div className="preview-generating">
              <div className="skeleton-code">
                <span /><span /><span /><span /><span />
              </div>
              <div className="preview-generating-copy">
                <span className="wave" />
                <strong>{branch.modelLabel} пишет ветку</strong>
                <p>{branch.detail}</p>
              </div>
            </div>
          )}

          {writers.length > 0 && (
            <div className="live-cursors">
              <span className="live-cursors-label"><i /> LIVE CURSORS</span>
              {writers.map((writer, index) => (
                <span
                  key={writer.id}
                  className="live-cursor"
                  style={{
                    color: writer.modelColor,
                    borderColor: `${writer.modelColor}55`,
                    top: `${22 + index * 27}px`,
                    left: `${12 + index * 18}px`,
                  }}
                >
                  <svg width="11" height="13" viewBox="0 0 11 13" aria-hidden="true">
                    <path d="M1 1v10l2.4-2.5L6 12l1.6-.9-2.5-3.3H9L1 1Z" fill="currentColor" />
                  </svg>
                  <b>{writer.modelLabel}</b>
                  <small>{writer.activeFile}:{writer.activeLine ?? 1}</small>
                </span>
              ))}
            </div>
          )}
        </div>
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
