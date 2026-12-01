import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  ArrowLeft,
  Check,
  ChevronRight,
  CircleDot,
  Code2,
  FileCode2,
  LayoutTemplate,
  GitCompareArrows,
  Loader2,
  Copy,
  Download,
  Save,
  Square,
  Trophy,
  X,
} from 'lucide-react';
import { api, uploadFile } from '../../lib/api';
import type { Branch, ModelsResponse } from '../../types';
import { useApp } from '../../state/AppContext';
import { useProjectLive } from '../../hooks/useProjectLive';
import type { WriterCursor } from './CodeEditor';

const CodeEditor = lazy(() => import('./CodeEditor').then((module) => ({ default: module.CodeEditor })));
import { ModelRoom } from './ModelRoom';
import { PreviewPane } from './PreviewPane';
import { CompareModal } from './CompareModal';

type SaveState = 'idle' | 'dirty' | 'saving' | 'saved' | 'error';

const STATUS_RU: Record<string, string> = {
  planning: 'план',
  generating: 'сборка',
  validating: 'проверка',
  reviewing: 'ревью',
  repairing: 'доработка',
  done: 'готово',
  failed: 'ошибка',
  cancelled: 'отменено',
  queued: 'в очереди',
  code: 'код',
  chat: 'чат',
  reasoning: 'рассуждение',
  long_context: 'длинный контекст',
  translation: 'перевод',
};

export function statusLabel(status: string | undefined): string {
  if (!status) return '';
  return STATUS_RU[status] ?? status;
}

function runningStatus(status: string | undefined): boolean {
  return ['planning', 'generating', 'validating', 'reviewing', 'repairing'].includes(status ?? '');
}

export function CodeWorkspace({ projectId }: { projectId: string }) {
  const { project, setProject, loading, error, connected, refresh } = useProjectLive(projectId);
  const { toast } = useApp();
  const [modelsData, setModelsData] = useState<ModelsResponse | null>(null);
  const [activeBranchId, setActiveBranchId] = useState<string | null>(null);
  const [activeFile, setActiveFile] = useState<string | null>(null);
  const [value, setValue] = useState('');
  const [saveState, setSaveState] = useState<SaveState>('idle');
  const [compareOpen, setCompareOpen] = useState(false);
  const [picking, setPicking] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  // File picked by the user while a branch streams; null follows the model's cursor.
  const [liveFilePick, setLiveFilePick] = useState<string | null>(null);
  // The canvas is the main stage; code is one click away. Both stay mounted.
  const [view, setView] = useState<'chat' | 'canvas' | 'code'>('canvas');
  const [followUp, setFollowUp] = useState('');
  const [refining, setRefining] = useState(false);
  const dirtyRef = useRef(false);
  const valueRef = useRef('');
  const autoSelected = useRef<string | null>(null);
  const saveTicket = useRef(0);
  const activeBranchRef = useRef<Branch | null>(null);
  const activeFileRef = useRef<string | null>(null);

  const activeBranch = useMemo(
    () => project?.branches.find((branch) => branch.id === activeBranchId) ?? null,
    [project, activeBranchId],
  );
  const busy = runningStatus(project?.status);

  useEffect(() => {
    valueRef.current = value;
  }, [value]);

  useEffect(() => {
    activeBranchRef.current = activeBranch;
  }, [activeBranch]);

  useEffect(() => {
    activeFileRef.current = activeFile;
  }, [activeFile]);

  useEffect(() => {
    api<ModelsResponse>('/api/models')
      .then(setModelsData)
      .catch((error: unknown) => toast(error instanceof Error ? error.message : 'Не удалось загрузить модели', 'error'));
  }, []);

  useEffect(() => {
    if (!project) return;
    if (!activeBranchId || !project.branches.some((branch) => branch.id === activeBranchId)) {
      const next =
        project.selectedBranchId ??
        project.branches.find((branch) => branch.files.length > 0)?.id ??
        project.branches[0]?.id ??
        null;
      setActiveBranchId(next);
    }
  }, [project, activeBranchId]);

  useEffect(() => {
    // Also after a build "with problems": the merged result is still the thing to look at.
    if (!['done', 'failed'].includes(project?.status ?? '') || !project?.selectedBranchId) return;
    if (autoSelected.current === project.id) return;
    autoSelected.current = project.id;
    setActiveBranchId(project.selectedBranchId);
  }, [project?.status, project?.selectedBranchId, project?.id]);

  useEffect(() => {
    if (!activeBranch) {
      setActiveFile(null);
      return;
    }
    if (activeFile && activeBranch.files.some((file) => file.path === activeFile)) return;
    const next =
      activeBranch.files.find((file) => file.path === activeBranch.entry)?.path ??
      activeBranch.files[0]?.path ??
      null;
    setActiveFile(next);
  }, [activeBranch, activeFile]);

  useEffect(() => {
    if (!activeBranch || !activeFile) {
      setValue('');
      return;
    }
    const file = activeBranch.files.find((entry) => entry.path === activeFile);
    if (!file) {
      setValue('');
      return;
    }
    if (!dirtyRef.current) {
      setValue(file.content);
      setSaveState('idle');
    }
  }, [activeBranch?.id, activeBranch?.files, activeFile]);

  const persist = async (branchId: string, path: string, content: string) => {
    const ticket = ++saveTicket.current;
    setSaveState('saving');
    try {
      await uploadFile(projectId, branchId, path, content);
      if (ticket === saveTicket.current) {
        if (valueRef.current === content) {
          dirtyRef.current = false;
          setSaveState('saved');
        } else {
          setSaveState('dirty');
        }
      }
    } catch (saveError) {
      if (ticket === saveTicket.current) setSaveState('error');
      toast(saveError instanceof Error ? saveError.message : 'Не удалось сохранить файл', 'error');
    }
  };

  useEffect(() => {
    if (!dirtyRef.current || !activeBranch || !activeFile) return;
    const branchId = activeBranch.id;
    const path = activeFile;
    const content = value;
    const timer = window.setTimeout(() => {
      void persist(branchId, path, content);
    }, 850);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, activeBranch?.id, activeFile]);

  const flushSave = async () => {
    if (!dirtyRef.current || !activeBranchRef.current || !activeFileRef.current) return;
    const branchId = activeBranchRef.current.id;
    const path = activeFileRef.current;
    const content = valueRef.current;
    dirtyRef.current = false;
    await persist(branchId, path, content);
  };

  const selectBranch = (branchId: string) => {
    if (branchId === activeBranchId) return;
    void flushSave();
    dirtyRef.current = false;
    setActiveBranchId(branchId);
    setActiveFile(null);
    setLiveFilePick(null);
    setSaveState('idle');
  };

  const selectFile = (path: string) => {
    if (path === activeFile) return;
    void flushSave();
    dirtyRef.current = false;
    setActiveFile(path);
    setSaveState('idle');
  };

  const onChange = (next: string) => {
    setValue(next);
    dirtyRef.current = true;
    setSaveState('dirty');
  };

  const cancelBuild = async () => {
    if (cancelling) return;
    setCancelling(true);
    try {
      await api(`/api/code/projects/${projectId}/cancel`, { method: 'POST', body: JSON.stringify({}) });
      toast('Останавливаем команду…', 'info');
    } catch (cancelError) {
      toast(cancelError instanceof Error ? cancelError.message : 'Не удалось остановить', 'error');
    } finally {
      setCancelling(false);
    }
  };

  const pickBranch = async (branchId: string) => {
    setPicking(branchId);
    try {
      await api(`/api/code/projects/${projectId}/select`, {
        method: 'POST',
        body: JSON.stringify({ branchId }),
      });
      await refresh();
      setActiveBranchId(branchId);
      setCompareOpen(false);
      toast('Ветка выбрана финальной', 'success');
    } catch (pickError) {
      toast(pickError instanceof Error ? pickError.message : 'Не удалось выбрать ветку', 'error');
    } finally {
      setPicking(null);
    }
  };

  if (loading && !project) {
    return (
      <div className="workspace-loading">
        <div className="director-loading-orbit"><span /><span /><span /></div>
        <p>Подключаемся к комнате режиссёра…</p>
      </div>
    );
  }

  if (!project) {
    return (
      <div className="workspace-error">
        <p className="eyebrow">Рабочая область</p>
        <h1>Проект не найден</h1>
        <p>{error ?? 'Возможно, он был удалён или принадлежит другому профилю.'}</p>
        <Link className="btn btn--accent" to="/code"><ArrowLeft size={14} /> К списку проектов</Link>
      </div>
    );
  }

  const writers: WriterCursor[] = project.branches
    .filter((branch) => ['writing', 'repairing', 'validating'].includes(branch.status))
    .map((branch) => ({
      id: branch.id,
      label: branch.modelLabel,
      color: branch.modelColor,
      file: branch.activeFile,
      line: branch.activeLine,
      status: branch.status,
    }));

  const activeFileData = activeBranch?.files.find((file) => file.path === activeFile) ?? null;
  const selectedBranch = project.branches.find((branch) => branch.id === project.selectedBranchId) ?? null;

  // Live mode: the branch is still streaming, show the files exactly as the model writes them.
  const liveFiles = activeBranch?.liveFiles ?? [];
  const liveMode =
    Boolean(activeBranch) &&
    (activeBranch!.files.length === 0 || activeBranch!.status === 'repairing') &&
    liveFiles.length > 0;
  const followedPath =
    (liveFilePick && liveFiles.some((file) => file.path === liveFilePick) ? liveFilePick : null) ??
    activeBranch?.activeFile ??
    liveFiles.at(-1)?.path ??
    null;
  const liveShown = liveFiles.find((file) => file.path === followedPath) ?? null;
  const following = !liveFilePick || liveFilePick === activeBranch?.activeFile;
  const waitingForTokens =
    Boolean(activeBranch) && activeBranch!.files.length === 0 && liveFiles.length === 0 && activeBranch!.status !== 'failed';

  return (
    <div className="code-workspace">
      <header className="workspace-topbar">
        <Link to="/code" className="back-button" aria-label="К проектам">
          <ArrowLeft size={17} />
        </Link>
        <div className="workspace-title">
          <h1>{project.title}</h1>
        </div>
        <div className="workspace-status">
          <span className={`build-status build-status--${project.status}`}>
            {runningStatus(project.status) && <span className="mini-spinner" />}
            {project.status === 'done' ? <Check size={12} /> : project.status === 'failed' ? <AlertTriangle size={12} /> : <CircleDot size={11} />}
            {statusLabel(project.status)}
          </span>
          <div className="team-chips">
            {project.branches.map((branch) => (
              <span key={branch.id} className="team-chip" title={branch.modelLabel}>
                <i style={{ background: branch.modelColor }} />
                {branch.modelLabel.replace(/^Demo · /, '')}
              </span>
            ))}
          </div>
        </div>
        <div className="view-switch" role="tablist" aria-label="Вид">
          <button role="tab" aria-selected={view === 'chat'} className={view === 'chat' ? 'active' : ''} onClick={() => setView('chat')}>
            Чат
          </button>
          <button role="tab" aria-selected={view === 'canvas'} className={view === 'canvas' ? 'active' : ''} onClick={() => setView('canvas')}>
            <LayoutTemplate size={16} strokeWidth={1.75} /> Превью
          </button>
          <button role="tab" aria-selected={view === 'code'} className={view === 'code' ? 'active' : ''} onClick={() => setView('code')}>
            <Code2 size={16} strokeWidth={1.75} /> Код
          </button>
        </div>
        <div className="workspace-actions">
          <button className="btn btn--ghost btn--small" onClick={() => setCompareOpen(true)}>
            <GitCompareArrows size={14} /> Сравнить
          </button>
          {busy ? (
            <button className="btn btn--danger btn--small" onClick={() => void cancelBuild()} disabled={cancelling}>
              {cancelling ? <span className="mini-spinner" /> : <Square size={12} fill="currentColor" />}
              Стоп
            </button>
          ) : (
            <>
              <a className="btn btn--ghost btn--small" href={`/api/code/projects/${project.id}/archive`}>
                <Download size={14} /> Архив
              </a>
              <Link to="/code" className="btn btn--accent btn--small">
                <ChevronRight size={14} /> Новая арена
              </Link>
            </>
          )}
        </div>
      </header>

      <div className="workspace-context">
        <div className="context-phase">
          <span className="context-pulse" />
          <span>{project.phase}</span>
        </div>
        <div className="context-stats">
          <span>{project.totalOutputTokens.toLocaleString('ru-RU')} выходных ток.</span>
          <span>{project.branches.length} ветки</span>
          <span>классификатор {(project.classificationConfidence * 100).toFixed(0)}%</span>
          {selectedBranch && <span className="context-selected"><Trophy size={11} /> {selectedBranch.modelLabel}</span>}
        </div>
      </div>

      <div className={`code-layout code-layout--${view}`}>
        <ModelRoom
          project={project}
          activeBranchId={activeBranchId}
          onSelectBranch={selectBranch}
          connected={connected}
        />

        <section className="workbench">
          <div className="workbench-head">
            <div className="branch-tabs">
              {project.branches.map((branch) => (
                <button
                  key={branch.id}
                  className={`branch-tab ${branch.id === activeBranchId ? 'branch-tab--active' : ''}`}
                  onClick={() => selectBranch(branch.id)}
                  style={{ '--model-color': branch.modelColor } as React.CSSProperties}
                >
                  <i />
                  {branch.modelLabel.replace(/^Demo · /, '')}
                  {branch.status === 'selected' && <Trophy size={10} />}
                  {['writing', 'repairing', 'validating', 'reviewing'].includes(branch.status) && <span className="mini-spinner" />}
                </button>
              ))}
            </div>
            <div className="file-breadcrumb">
              {liveMode && liveShown ? (
                <>
                  <FileCode2 size={13} />
                  <span>{activeBranch?.modelLabel}</span>
                  <ChevronRight size={11} />
                  <strong>{liveShown.path}</strong>
                  <span className="live-badge">{liveShown.complete ? 'записан' : 'пишется'}</span>
                </>
              ) : activeFile ? (
                <>
                  <FileCode2 size={13} />
                  <span>{activeBranch?.modelLabel}</span>
                  <ChevronRight size={11} />
                  <strong>{activeFile}</strong>
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => {
                      const text = activeFileData?.content ?? value;
                      void navigator.clipboard.writeText(text).then(
                        () => toast('Файл скопирован', 'success'),
                        () => toast('Не удалось скопировать файл', 'error'),
                      );
                    }}
                  >
                    <Copy size={12} /> Копировать
                  </button>
                </>
              ) : (
                <span className="muted">файлы ещё не готовы</span>
              )}
            </div>
            <SaveIndicator state={saveState} busy={busy} />
          </div>

          <div className="workbench-body">
            <aside className="file-tree">
              <div className="file-tree-head">
                <span>{liveMode ? 'Живые файлы' : 'Файлы'}</span>
                <small>{liveMode ? liveFiles.length : activeBranch?.files.length ?? 0}</small>
              </div>
              {liveMode ? (
                <>
                  {liveFiles.map((file) => (
                    <button
                      key={file.path}
                      className={`file-row ${file.path === followedPath ? 'file-row--active' : ''}`}
                      onClick={() => setLiveFilePick(file.path)}
                    >
                      <FileCode2 size={12} />
                      <span>{file.path}</span>
                      {file.complete ? <Check size={11} /> : <span className="mini-spinner" />}
                    </button>
                  ))}
                  {!following && (
                    <button className="text-button file-tree-follow" onClick={() => setLiveFilePick(null)}>
                      следить за моделью
                    </button>
                  )}
                </>
              ) : activeBranch?.files.length ? (
                activeBranch.files.map((file) => (
                  <button
                    key={file.path}
                    className={`file-row ${file.path === activeFile ? 'file-row--active' : ''}`}
                    onClick={() => selectFile(file.path)}
                  >
                    <FileCode2 size={12} />
                    <span>{file.path}</span>
                    <i>+{file.additions}</i>
                  </button>
                ))
              ) : (
                <div className="file-tree-empty">
                  <Loader2 size={13} />
                  ждём файлы
                </div>
              )}
              {activeBranch?.validation && (
                <div className={`file-tree-validation ${activeBranch.validation.ok ? 'is-ok' : 'is-bad'}`}>
                  {activeBranch.validation.ok ? <Check size={12} /> : <X size={12} />}
                  {activeBranch.validation.ok ? 'valid' : `${activeBranch.validation.errors.length} ошибок`}
                </div>
              )}
            </aside>

            <div className="editor-column">
              {writers.length > 0 && (
                <div className="writer-rail">
                  <span className="writer-rail-label">Живой</span>
                  {writers.map((writer) => (
                    <span key={writer.id} className="writer-rail-item" style={{ color: writer.color }}>
                      <svg width="10" height="12" viewBox="0 0 11 13" aria-hidden="true">
                        <path d="M1 1v10l2.4-2.5L6 12l1.6-.9-2.5-3.3H9L1 1Z" fill="currentColor" />
                      </svg>
                      <b>{writer.label}</b>
                      <small>{writer.file ?? 'structuring'}{writer.line ? `:${writer.line}` : ''}</small>
                    </span>
                  ))}
                </div>
              )}
              {view !== 'code' ? (
                <div className="editor-placeholder">
                  <p>Редактор откроется на вкладке «Код».</p>
                </div>
              ) : (
                <Suspense fallback={<div className="editor-loading"><span className="spinner" /> Загружаем редактор</div>}>
                  {liveMode && liveShown && activeBranch ? (
                    <CodeEditor
                      path={`${activeBranch.id}/${liveShown.path}`}
                      value={liveShown.content}
                      onChange={() => undefined}
                      writers={writers}
                      readOnly
                      followLine={following && liveShown.path === activeBranch.activeFile ? activeBranch.activeLine : null}
                    />
                  ) : (
                    <CodeEditor
                      path={activeFile ? `${activeBranch?.id}/${activeFile}` : null}
                      value={value}
                      onChange={onChange}
                      writers={writers}
                      readOnly={busy}
                    />
                  )}
                </Suspense>
              )}
              {waitingForTokens && activeBranch && (
                <div className="editor-writing-overlay">
                  <div className="terminal-window">
                    <div className="terminal-bar"><span /><span /><span /><b>{activeBranch.modelLabel} · живой</b></div>
                    <div className="terminal-body">
                      <p><em>›</em><span>{activeBranch.detail || 'получила задачу'}</span></p>
                      <p><em>›</em><span>токенов: {activeBranch.tokens}</span></p>
                    </div>
                  </div>
                  <span className="overlay-note">Код появится здесь с первыми токенами файла.</span>
                </div>
              )}
            </div>
          </div>

          {activeBranch?.error && (
            <div className="branch-error-bar"><AlertTriangle size={13} /> {activeBranch.error}</div>
          )}
          {activeBranch?.validation && !activeBranch.validation.ok && activeBranch.validation.errors.length > 0 && (
            <div className="diagnostic-bar">
              <AlertTriangle size={13} />
              <span>{activeBranch.validation.errors[0]}</span>
              {activeBranch.validation.errors.length > 1 && <small>+{activeBranch.validation.errors.length - 1}</small>}
            </div>
          )}
          {activeBranch && activeFileData && (
            <div className="workbench-foot">
              <span>{activeBranch.kind === 'static' ? 'static bundle' : 'node server'}</span>
              <span>entry: {activeBranch.entry}</span>
              <span>{activeBranch.files.length} files</span>
              <span>сохранено в UTF-8</span>
            </div>
          )}
        </section>

        <form
          className="followup-bar"
          onSubmit={(event) => {
            event.preventDefault();
            const instruction = followUp.trim();
            if (instruction.length < 2 || refining || busy) return;
            setRefining(true);
            void api<{ project: typeof project }>(`/api/code/projects/${project.id}/followup`, {
              method: 'POST',
              body: JSON.stringify({ instruction }),
            })
              .then((result) => {
                setProject(result.project);
                setFollowUp('');
                toast('Доработка запущена', 'success');
              })
              .catch((error: unknown) => toast(error instanceof Error ? error.message : 'Не удалось доработать', 'error'))
              .finally(() => setRefining(false));
          }}
        >
          <input
            className="followup-input"
            value={followUp}
            onChange={(event) => setFollowUp(event.target.value)}
            placeholder="Что поправить в этом проекте…"
            aria-label="Доработка проекта"
            disabled={busy || refining}
          />
          <button className="btn btn--accent btn--small" type="submit" disabled={busy || refining || followUp.trim().length < 2}>
            {refining ? 'Запускаем…' : 'Доработать'}
          </button>
        </form>
        <PreviewPane
          key={activeBranch?.id ?? 'none'}
          projectId={project.id}
          project={project}
          branch={activeBranch}
          allBranches={project.branches}
          capabilities={modelsData?.sandbox ?? null}
          onCopyFile={(text) => {
            void navigator.clipboard.writeText(text).then(
              () => toast('Файл скопирован', 'success'),
              () => toast('Не удалось скопировать файл', 'error'),
            );
          }}
        />
      </div>

      <CompareModal
        open={compareOpen}
        onClose={() => setCompareOpen(false)}
        project={project}
        onInspect={(branchId) => {
          selectBranch(branchId);
          setCompareOpen(false);
        }}
        onPick={(branchId) => void pickBranch(branchId)}
        picking={picking}
      />
    </div>
  );
}

function SaveIndicator({ state, busy }: { state: SaveState; busy: boolean }) {
  const label =
    state === 'saving'
      ? 'сохраняем…'
      : state === 'saved'
        ? 'сохранено'
        : state === 'dirty'
          ? 'не сохранено'
          : state === 'error'
            ? 'ошибка сохранения'
            : busy
              ? 'read-only пока команда работает'
              : 'автосохранение';
  return (
    <span className={`save-indicator save-indicator--${state}`}>
      {state === 'saving' ? <Loader2 size={11} className="spin" /> : <Save size={11} />}
      {label}
    </span>
  );
}
