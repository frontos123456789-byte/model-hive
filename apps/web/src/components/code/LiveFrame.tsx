import { useEffect, useMemo, useRef, useState } from 'react';
import type { Branch, CodeProject } from '../../types';
import { buildLiveDocument, buildTeamDocument, liveShell, type PlacedTarget } from '../../lib/livePreview';

interface CursorPoint {
  x: number;
  y: number;
  h: number;
}

export interface CanvasAgent {
  id: string;
  label: string;
  color: string;
  file: string | null;
  line: number | null;
  /** Typing right now (shows the cursor over the page). */
  writing: boolean;
  /** Visible in the zone at all (joined the team / has started). */
  present: boolean;
}

const SHELL = liveShell();

/**
 * Sandboxed live page plus model cursors. Cursor coordinates come from the
 * rendered page (where each model's latest output landed); the transition
 * only smooths the move between two real points.
 */
function LiveCanvas({
  html,
  targets,
  agents,
  virtualWidth,
  compact = false,
  fit = false,
  emptyNote,
}: {
  html: string | null;
  targets: PlacedTarget[];
  agents: CanvasAgent[];
  virtualWidth: number;
  compact?: boolean;
  /** Team view: scale the whole page into the zone instead of following one cursor. */
  fit?: boolean;
  emptyNote?: React.ReactNode;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [points, setPoints] = useState<Record<string, CursorPoint>>({});
  const [docHeight, setDocHeight] = useState(0);
  const [typing, setTyping] = useState(false);

  useEffect(() => {
    const element = wrapRef.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return;
      const data = event.data as { __mh?: string; points?: Record<string, CursorPoint>; docHeight?: number } | null;
      if (!data || typeof data !== 'object') return;
      if (data.__mh === 'ready') setReady(true);
      if (data.__mh === 'cursors' && data.points && typeof data.points === 'object') {
        const next: Record<string, CursorPoint> = {};
        for (const [id, point] of Object.entries(data.points)) {
          if (Number.isFinite(point?.x) && Number.isFinite(point?.y)) next[id] = { x: point.x, y: point.y, h: Number(point.h) || 16 };
        }
        setPoints(next);
        if (Number.isFinite(data.docHeight)) setDocHeight(Number(data.docHeight));
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // Push each new version of the page into the frame (no reload, no flicker).
  useEffect(() => {
    if (!ready || html === null) return;
    const frame = frameRef.current?.contentWindow;
    if (!frame) return;
    const handle = window.requestAnimationFrame(() => {
      // Opaque-origin sandboxed frame: "*" is the only possible target. The payload is the user's generated page.
      frame.postMessage({ __mh: 'render', html, targets, fit }, '*');
    });
    setTyping(true);
    const settle = window.setTimeout(() => setTyping(false), 450);
    return () => {
      window.cancelAnimationFrame(handle);
      window.clearTimeout(settle);
    };
  }, [ready, html, targets, fit]);

  const widthScale = size.width > 0 ? Math.min(1, size.width / virtualWidth) : 1;
  const scale =
    fit && docHeight > 0 && size.height > 0 ? Math.max(0.22, Math.min(widthScale, size.height / docHeight)) : widthScale;
  const frameHeight = fit ? Math.max(size.height / scale, docHeight) : size.height / scale;
  const offsetX = fit ? Math.max(0, (size.width - virtualWidth * scale) / 2) : 0;
  const present = agents.filter((agent) => agent.present);
  // Team view: when the page is taller than the zone even when scaled down, the zone scrolls.
  const contentHeight = fit ? Math.max(size.height, docHeight * scale) : size.height;

  return (
    <div className={`live-frame ${compact ? 'live-frame--compact' : ''} ${fit ? 'live-frame--fit' : ''}`} ref={wrapRef}>
      <div className="live-frame-content" style={{ height: contentHeight || '100%' }}>
      <iframe
        ref={frameRef}
        className="live-frame-iframe"
        title="Живая сборка"
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={SHELL}
        style={{
          width: virtualWidth,
          height: frameHeight,
          transform: `translateX(${offsetX}px) scale(${scale})`,
          visibility: html === null ? 'hidden' : 'visible',
        }}
      />
      {html === null && <div className="live-frame-waiting">{emptyNote}</div>}
      {present.map((agent, index) => {
        const point = html !== null ? points[agent.id] : undefined;
        // Before the page exists, cursors wait spread across the empty zone.
        const x = point ? offsetX + point.x * scale : size.width * (0.24 + (index % 3) * 0.24);
        const y = point ? point.y * scale : size.height * (0.38 + (index % 2) * 0.16);
        if (!point && html !== null && !agent.writing) return null;
        const line = agent.line ? `:${agent.line}` : '';
        return (
          <div
            key={agent.id}
            className={[
              'model-cursor',
              typing && agent.writing ? 'model-cursor--typing' : '',
              y > contentHeight - 44 ? 'model-cursor--above' : '',
              x > size.width - 170 ? 'model-cursor--left' : '',
            ].join(' ')}
            style={{ '--cursor-color': agent.color, transform: `translate(${x}px, ${y}px)` } as React.CSSProperties}
          >
            <span className="model-cursor-caret" style={{ height: Math.max(10, (point?.h ?? 16) * scale) }} />
            <svg className="model-cursor-arrow" width="14" height="17" viewBox="0 0 11 13" aria-hidden="true">
              <path d="M1 1v10l2.4-2.5L6 12l1.6-.9-2.5-3.3H9L1 1Z" fill="currentColor" stroke="#000" strokeWidth=".6" />
            </svg>
            <span className="model-cursor-label">
              <b>{agent.label}</b>
              {!compact && agent.file && <small>{agent.file}{line}</small>}
            </span>
          </div>
        );
      })}
      </div>
    </div>
  );
}

/** Arena mode (older projects): one branch, one page, one cursor. */
export function LiveFrame({
  branch,
  virtualWidth,
  compact = false,
}: {
  branch: Branch;
  virtualWidth: number;
  compact?: boolean;
}) {
  const liveFiles = branch.liveFiles;
  const live = useMemo(() => buildLiveDocument(liveFiles ?? [], branch.activeFile), [liveFiles, branch.activeFile]);
  const targets = useMemo(() => [{ ...live.target, id: branch.id, scope: null }], [live.target, branch.id]);
  const writing = ['writing', 'repairing'].includes(branch.status);
  const files = liveFiles ?? [];
  return (
    <LiveCanvas
      html={live.html}
      targets={targets}
      virtualWidth={virtualWidth}
      compact={compact}
      agents={[
        {
          id: branch.id,
          label: branch.modelLabel,
          color: branch.modelColor,
          file: branch.activeFile,
          line: branch.activeLine,
          writing,
          present: writing && live.html !== null,
        },
      ]}
      emptyNote={
        <>
          <span className="wave" />
          <strong>{branch.modelLabel}</strong>
          <p>{files.length ? `пишет ${branch.activeFile ?? files.at(-1)?.path} — страница появится с первым HTML` : branch.detail || 'получила задачу'}</p>
        </>
      }
    />
  );
}

/**
 * Team mode: ONE shared zone. It starts as an empty rectangle; agents' cursors
 * appear as they join; once the page is split into sections, all of them
 * build the same page at the same time, each inside its own section.
 */
export function TeamZone({ project, virtualWidth }: { project: CodeProject; virtualWidth: number }) {
  const agents = useMemo(
    () => project.branches.filter((branch) => branch.id !== project.teamResultBranchId && branch.modelId !== 'team'),
    [project.branches, project.teamResultBranchId],
  );
  const plan = project.team ?? null;
  const doc = useMemo(
    () =>
      plan
        ? buildTeamDocument(
            plan,
            agents.map((agent) => ({
              id: agent.id,
              liveFiles: agent.liveFiles,
              files: agent.files,
              activeFile: agent.activeFile,
              color: agent.modelColor,
            })),
          )
        : { html: null, targets: [] },
    [plan, agents],
  );
  const joined = agents.filter((agent) => agent.activity.some((entry) => entry.phase === 'join') || agent.status !== 'queued' || plan);
  return (
    <LiveCanvas
      html={doc.html}
      targets={doc.targets}
      virtualWidth={virtualWidth}
      fit
      agents={agents.map((agent) => ({
        id: agent.id,
        label: agent.modelLabel,
        color: agent.modelColor,
        file: agent.activeFile,
        line: agent.activeLine,
        writing: ['writing', 'repairing'].includes(agent.status),
        present: joined.includes(agent) && agent.status !== 'failed',
      }))}
      emptyNote={
        <p className="team-zone-note">
          {joined.length < agents.length
            ? `Агенты подключаются · ${joined.length} из ${agents.length}`
            : 'Все на месте · режиссёр делит сайт на блоки'}
        </p>
      }
    />
  );
}
