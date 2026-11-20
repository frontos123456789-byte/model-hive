import { useEffect, useMemo, useRef, useState } from 'react';
import type { Branch } from '../../types';
import { buildLiveDocument, liveShell } from '../../lib/livePreview';

interface CursorPoint {
  x: number;
  y: number;
  h: number;
  kind: string;
}

const SHELL = liveShell();

/**
 * Renders a branch while its model is still writing it. The page is rebuilt
 * from the streamed files; the cursor sits where the model's latest output
 * landed in the rendered page and glides there as new tokens arrive.
 */
export function LiveFrame({
  branch,
  virtualWidth,
  compact = false,
}: {
  branch: Branch;
  virtualWidth: number;
  compact?: boolean;
}) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [cursor, setCursor] = useState<CursorPoint | null>(null);
  const [typing, setTyping] = useState(false);

  const liveFiles = branch.liveFiles;
  const files = liveFiles ?? [];
  const live = useMemo(() => buildLiveDocument(liveFiles ?? [], branch.activeFile), [liveFiles, branch.activeFile]);
  const writing = ['writing', 'repairing'].includes(branch.status);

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
      const data = event.data as { __mh?: string; x?: number; y?: number; h?: number; kind?: string } | null;
      if (!data || typeof data !== 'object') return;
      if (data.__mh === 'ready') setReady(true);
      if (data.__mh === 'cursor' && Number.isFinite(data.x) && Number.isFinite(data.y)) {
        setCursor({ x: data.x!, y: data.y!, h: Number(data.h) || 16, kind: String(data.kind ?? 'text') });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // Push each new version of the page into the frame (no reload, no flicker).
  useEffect(() => {
    if (!ready || live.html === null) return;
    const frame = frameRef.current?.contentWindow;
    if (!frame) return;
    const handle = window.requestAnimationFrame(() => {
      // Opaque-origin sandboxed frame: "*" is the only possible target. The payload is the user's generated page.
      frame.postMessage({ __mh: 'render', html: live.html, target: live.target }, '*');
    });
    setTyping(true);
    const settle = window.setTimeout(() => setTyping(false), 450);
    return () => {
      window.cancelAnimationFrame(handle);
      window.clearTimeout(settle);
    };
  }, [ready, live]);

  const scale = size.width > 0 ? Math.min(1, size.width / virtualWidth) : 1;
  const frameHeight = scale > 0 ? size.height / scale : size.height;
  const line = branch.activeLine ? `:${branch.activeLine}` : '';

  return (
    <div className={`live-frame ${compact ? 'live-frame--compact' : ''}`} ref={wrapRef}>
      <iframe
        ref={frameRef}
        className="live-frame-iframe"
        title={`Живая сборка ${branch.modelLabel}`}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={SHELL}
        style={{ width: virtualWidth, height: frameHeight, transform: `scale(${scale})` }}
      />
      {live.html === null && (
        <div className="live-frame-waiting">
          <span className="wave" />
          <strong>{branch.modelLabel}</strong>
          <p>{files.length ? `пишет ${branch.activeFile ?? files.at(-1)?.path} — страница появится с первым HTML` : branch.detail || 'получила задачу'}</p>
        </div>
      )}
      {cursor && live.html !== null && writing && (
        <div
          className={[
            'model-cursor',
            typing ? 'model-cursor--typing' : '',
            cursor.y * scale > size.height - 44 ? 'model-cursor--above' : '',
            cursor.x * scale > size.width - 170 ? 'model-cursor--left' : '',
          ].join(' ')}
          style={
            {
              '--cursor-color': branch.modelColor,
              transform: `translate(${cursor.x * scale}px, ${cursor.y * scale}px)`,
            } as React.CSSProperties
          }
        >
          <span className="model-cursor-caret" style={{ height: Math.max(10, cursor.h * scale) }} />
          <svg className="model-cursor-arrow" width="14" height="17" viewBox="0 0 11 13" aria-hidden="true">
            <path d="M1 1v10l2.4-2.5L6 12l1.6-.9-2.5-3.3H9L1 1Z" fill="currentColor" stroke="#000" strokeWidth=".6" />
          </svg>
          <span className="model-cursor-label">
            <b>{branch.modelLabel}</b>
            {!compact && <small>{branch.activeFile ?? '…'}{line}</small>}
          </span>
        </div>
      )}
    </div>
  );
}
