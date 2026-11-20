import { useEffect, useMemo, useRef, useState } from 'react';
import type { Branch, CodeProject, CrewRole } from '../../types';
import {
  buildCrewDocument,
  buildLiveDocument,
  buildTeamDocument,
  liveShell,
  type PlacedTarget,
} from '../../lib/livePreview';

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
  /** Latest thing this agent said (sandbox chat), shown next to its cursor. */
  bubble?: string | null;
}

const SHELL = liveShell();

/**
 * Sandboxed live page plus model cursors.
 *
 * Cursor targets come from the rendered page (where each model's latest
 * output landed). One requestAnimationFrame loop eases every cursor towards
 * its target and drives the camera: the page is shown at reading size, and
 * when a cursor works outside the visible area the camera smoothly zooms out
 * until every cursor is in frame (and back in when they return).
 */
const MIN_CAMERA = 0.2;

/**
 * Live view only: CSS viewport units (vh/svh/dvh/lvh) are pinned to the
 * normal reading viewport, so a tall camera frame does not stretch 100vh
 * heroes. The finished site keeps its real units.
 */
function pinViewportUnits(html: string, viewportHeight: number): string {
  const unit = Math.max(1, viewportHeight) / 100;
  const pinned = html.replace(/<style>([\s\S]*?)<\/style>/gi, (_block, css: string) =>
    `<style>${css.replace(/(-?\d*\.?\d+)(?:s|d|l)?vh\b/g, (_m, value: string) => `${(Number(value) * unit).toFixed(2)}px`)}</style>`,
  );
  return pinned;
}

type ScreenTarget = { x: number; y: number; doc: boolean };

function LiveCanvas({
  html,
  targets,
  agents,
  virtualWidth,
  compact = false,
  fit = false,
  emptyNote,
  idle = 'row',
}: {
  html: string | null;
  targets: PlacedTarget[];
  agents: CanvasAgent[];
  virtualWidth: number;
  compact?: boolean;
  /** Shared zone: camera keeps every cursor in frame instead of following one. */
  fit?: boolean;
  emptyNote?: React.ReactNode;
  /** Where cursors wait before the page exists: a row, or a circle (sandbox talk). */
  idle?: 'row' | 'circle';
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const cursorEls = useRef(new Map<string, HTMLDivElement>());
  const positions = useRef(new Map<string, { x: number; y: number }>());
  const camera = useRef({ scale: 1, initialised: false });
  const live = useRef<{ targets: Map<string, ScreenTarget>; cameraTarget: number; width: number }>({
    targets: new Map(),
    cameraTarget: 1,
    width: 0,
  });
  const [ready, setReady] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [points, setPoints] = useState<Record<string, CursorPoint>>({});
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
      const data = event.data as { __mh?: string; points?: Record<string, CursorPoint> } | null;
      if (!data || typeof data !== 'object') return;
      if (data.__mh === 'ready') setReady(true);
      if (data.__mh === 'cursors' && data.points && typeof data.points === 'object') {
        const next: Record<string, CursorPoint> = {};
        for (const [id, point] of Object.entries(data.points)) {
          if (Number.isFinite(point?.x) && Number.isFinite(point?.y)) next[id] = { x: point.x, y: point.y, h: Number(point.h) || 16 };
        }
        setPoints(next);
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  const readingViewport = size.width > 0 ? size.height / Math.min(1, size.width / virtualWidth) : 800;

  // Push each new version of the page into the frame (no reload, no flicker).
  useEffect(() => {
    if (!ready || html === null) return;
    const frame = frameRef.current?.contentWindow;
    if (!frame) return;
    const page = fit ? pinViewportUnits(html, readingViewport) : html;
    const handle = window.requestAnimationFrame(() => {
      // Opaque-origin sandboxed frame: "*" is the only possible target. The payload is the user's generated page.
      frame.postMessage({ __mh: 'render', html: page, targets, fit }, '*');
    });
    setTyping(true);
    const settle = window.setTimeout(() => setTyping(false), 450);
    return () => {
      window.cancelAnimationFrame(handle);
      window.clearTimeout(settle);
    };
  }, [ready, html, targets, fit, readingViewport]);

  const present = agents.filter((agent) => agent.present);
  const readingScale = size.width > 0 ? Math.min(1, size.width / virtualWidth) : 1;

  // Camera target: reading size, zoomed out just enough to keep every cursor in frame.
  let cameraTarget = readingScale;
  if (fit && html !== null && size.height > 0) {
    let maxY = 0;
    let maxX = 0;
    for (const agent of present) {
      const point = points[agent.id];
      if (!point) continue;
      maxY = Math.max(maxY, point.y + point.h);
      maxX = Math.max(maxX, point.x);
    }
    if (maxY > 0) cameraTarget = Math.min(cameraTarget, (size.height - 64) / (maxY + 48));
    if (maxX > 0) cameraTarget = Math.min(cameraTarget, (size.width - 24) / (maxX + 24));
    cameraTarget = Math.max(MIN_CAMERA, cameraTarget);
  }
  // Shared zone: a constant, tall frame so zooming out never resizes the page (no feedback loop);
  // viewport units in the page are pinned to the normal reading viewport instead (see pinViewportUnits).
  const frameHeight = fit ? size.height / MIN_CAMERA : size.height / readingScale;

  // Screen targets for this render; the animation loop eases towards them.
  const screenTargets = new Map<string, ScreenTarget>();
  present.forEach((agent, index) => {
    const point = html !== null ? points[agent.id] : undefined;
    if (point) {
      screenTargets.set(agent.id, { x: point.x, y: point.y, doc: true });
      return;
    }
    if (html !== null && !agent.writing) return;
    // Before the page exists, cursors wait in the empty zone (in a circle while they talk).
    const angle = (index / Math.max(1, present.length)) * Math.PI * 2 - Math.PI / 2;
    const x = idle === 'circle' ? size.width * (0.42 + 0.26 * Math.cos(angle)) : size.width * (0.24 + (index % 3) * 0.24);
    const y = idle === 'circle' ? size.height * (0.42 + 0.24 * Math.sin(angle)) : size.height * (0.38 + (index % 2) * 0.16);
    screenTargets.set(agent.id, { x, y, doc: false });
  });
  live.current = { targets: screenTargets, cameraTarget: fit ? cameraTarget : readingScale, width: size.width };

  useEffect(() => {
    let frameId = 0;
    let last = performance.now();
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      const { targets: goals, cameraTarget: cameraGoal, width } = live.current;
      const cam = camera.current;
      if (!cam.initialised) {
        cam.scale = cameraGoal;
        cam.initialised = true;
      }
      // Critically damped easing: cursors are quicker than the camera.
      const cursorEase = reduced ? 1 : 1 - Math.exp(-dt * 8);
      const cameraEase = reduced ? 1 : 1 - Math.exp(-dt * 3.2);
      cam.scale += (cameraGoal - cam.scale) * cameraEase;
      const offsetX = fit ? Math.max(0, (width - virtualWidth * cam.scale) / 2) : 0;
      const frame = frameRef.current;
      if (frame) frame.style.transform = `translate(${offsetX}px, 0) scale(${cam.scale})`;
      for (const [id, element] of cursorEls.current) {
        const goal = goals.get(id);
        if (!goal) continue;
        const gx = goal.doc ? offsetX + goal.x * cam.scale : goal.x;
        const gy = goal.doc ? goal.y * cam.scale : goal.y;
        const position = positions.current.get(id) ?? { x: gx, y: gy };
        position.x += (gx - position.x) * cursorEase;
        position.y += (gy - position.y) * cursorEase;
        positions.current.set(id, position);
        element.style.transform = `translate(${position.x}px, ${position.y}px)`;
      }
      frameId = window.requestAnimationFrame(tick);
    };
    frameId = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frameId);
  }, [fit, virtualWidth]);

  return (
    <div className={`live-frame ${compact ? 'live-frame--compact' : ''} ${fit ? 'live-frame--fit' : ''}`} ref={wrapRef}>
      <iframe
        ref={frameRef}
        className="live-frame-iframe"
        title="Живая сборка"
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={SHELL}
        style={{ width: virtualWidth, height: frameHeight, visibility: html === null ? 'hidden' : 'visible' }}
      />
      {html === null && <div className="live-frame-waiting">{emptyNote}</div>}
      {present.map((agent) => {
        const goal = screenTargets.get(agent.id);
        if (!goal) return null;
        const scale = camera.current.scale;
        const screenX = goal.doc ? goal.x * cameraTarget : goal.x;
        const screenY = goal.doc ? goal.y * cameraTarget : goal.y;
        const point = points[agent.id];
        const line = agent.line ? `:${agent.line}` : '';
        return (
          <div
            key={agent.id}
            ref={(element) => {
              if (element) cursorEls.current.set(agent.id, element);
              else cursorEls.current.delete(agent.id);
            }}
            className={[
              'model-cursor',
              typing && agent.writing ? 'model-cursor--typing' : '',
              screenY > size.height - 44 ? 'model-cursor--above' : '',
              screenX > size.width - 170 ? 'model-cursor--left' : '',
            ].join(' ')}
            style={{ '--cursor-color': agent.color } as React.CSSProperties}
          >
            <span className="model-cursor-caret" style={{ height: Math.max(10, (point?.h ?? 16) * scale) }} />
            <svg className="model-cursor-arrow" width="14" height="17" viewBox="0 0 11 13" aria-hidden="true">
              <path d="M1 1v10l2.4-2.5L6 12l1.6-.9-2.5-3.3H9L1 1Z" fill="currentColor" stroke="#000" strokeWidth=".6" />
            </svg>
            <span className="model-cursor-label">
              <b>{agent.label}</b>
              {!compact && agent.file && <small>{agent.file}{line}</small>}
            </span>
            {agent.bubble && html === null && (
              <span className="crew-bubble" style={{ borderColor: agent.color }}>
                {agent.bubble}
              </span>
            )}
          </div>
        );
      })}
      {fit && html !== null && cameraTarget < readingScale - 0.01 && (
        <span className="camera-badge">камера отдалена · {Math.round((cameraTarget / readingScale) * 100)}%</span>
      )}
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

const ROLE_LABEL: Record<CrewRole, string> = {
  copy: 'текст',
  design: 'дизайн',
  code: 'функционал',
  helper: 'помощь',
};

/**
 * Crew mode: one zone, two scenes. First the sandbox — agents gather in a
 * circle and talk (their real replies appear next to their cursors) while the
 * director settles roles. Then the director moves them onto the canvas: the
 * same cursors glide to where each agent works on the one shared page.
 */
export function CrewZone({ project, virtualWidth }: { project: CodeProject; virtualWidth: number }) {
  const crew = project.crew ?? null;
  const agents = useMemo(
    () => project.branches.filter((branch) => branch.id !== project.teamResultBranchId && branch.modelId !== 'team'),
    [project.branches, project.teamResultBranchId],
  );
  const doc = useMemo(
    () =>
      crew && crew.stage !== 'lobby'
        ? buildCrewDocument(
            crew,
            agents.map((agent) => ({
              id: agent.id,
              role: crew.roles[agent.id],
              liveFiles: agent.liveFiles,
              files: agent.files,
              activeFile: agent.activeFile,
            })),
          )
        : { html: null, targets: [] },
    [crew, agents],
  );
  const lastWords = (id: string) => [...(crew?.chat ?? [])].reverse().find((message) => message.from === id)?.text ?? null;
  const directorLines = (crew?.chat ?? []).filter((message) => message.from === 'director').slice(-2);
  // A handed-over role: only the newest agent holding it shows a cursor.
  const latestForRole = new Map<CrewRole, string>();
  for (const agent of agents) {
    const role = crew?.roles[agent.id];
    if (role) latestForRole.set(role, agent.id);
  }
  return (
    <LiveCanvas
      html={doc.html}
      targets={doc.targets}
      virtualWidth={virtualWidth}
      fit
      idle="circle"
      agents={agents.map((agent) => {
        const role = crew?.roles[agent.id];
        const joined = agent.activity.some((entry) => entry.phase === 'join') || agent.status !== 'queued' || Boolean(role);
        return {
          id: agent.id,
          label: agent.modelLabel,
          color: agent.modelColor,
          file: role ? `${ROLE_LABEL[role]}${agent.activeFile ? ` · ${agent.activeFile}` : ''}` : null,
          line: agent.activeLine,
          writing: ['writing', 'repairing'].includes(agent.status),
          present: joined && agent.status !== 'failed' && (!role || latestForRole.get(role) === agent.id),
          bubble: lastWords(agent.id),
        };
      })}
      emptyNote={
        <div className="crew-lobby">
          <span className="crew-lobby-title">ПЕСОЧНИЦА</span>
          {directorLines.map((message) => (
            <p key={message.id} className="crew-director-line">
              <b>Директор:</b> {message.text}
            </p>
          ))}
          {!directorLines.length && <p className="crew-director-line">Агенты заходят в песочницу…</p>}
        </div>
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
