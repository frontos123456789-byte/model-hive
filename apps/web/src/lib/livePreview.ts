import type { CrewRole, CrewState, LiveFile, TeamPlan } from '../types';

/**
 * Live preview of a branch while the model is still streaming it.
 *
 * The page is assembled from the files decoded so far and rendered inside a
 * sandboxed iframe (no same-origin, CSP with connect-src 'none'). A small
 * helper inside the frame swaps in each new version of the DOM without a
 * reload and reports where the model is writing right now, so the cursor in
 * the parent follows real output instead of a canned animation.
 */

export interface CursorTarget {
  /** html: the end of the last text the model wrote; css/js: an element the current code refers to. */
  mode: 'html' | 'css' | 'js' | 'none';
  selector: string | null;
}

/** One cursor to place: whose it is and, in team mode, the section it works in. */
export interface PlacedTarget extends CursorTarget {
  id: string;
  scope: string | null;
}

export interface LiveDocument {
  html: string | null;
  target: CursorTarget;
}

export interface TeamDocument {
  html: string | null;
  targets: PlacedTarget[];
}

const CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";

function normalize(path: string): string {
  return path.replace(/^\.?\//, '').replace(/\\/g, '/');
}

function pickEntry(files: LiveFile[]): LiveFile | null {
  return (
    files.find((file) => /(^|\/)index\.html?$/i.test(file.path)) ??
    files.find((file) => /\.html?$/i.test(file.path)) ??
    null
  );
}

function escapeStyle(css: string): string {
  return css.replace(/<\/style/gi, '<\\/style');
}

/** Drops a half-written tag at the end (`<div cla`) so the parser does not swallow it as text. */
function trimPartialTag(html: string): string {
  const open = html.lastIndexOf('<');
  return open > html.lastIndexOf('>') ? html.slice(0, open) : html;
}

/** Last CSS selector the model has started a rule for. */
function currentCssSelector(css: string): string | null {
  const brace = css.lastIndexOf('{');
  if (brace < 0) return null;
  const before = css.slice(0, brace);
  // "{" is a delimiter too, so rules nested in @media resolve to their own selector.
  const start = Math.max(before.lastIndexOf('}'), before.lastIndexOf(';'), before.lastIndexOf('{'), before.lastIndexOf('*/'));
  const selector = before
    .slice(start + 1)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .trim()
    .split(',')[0]
    ?.replace(/::?(hover|focus|focus-visible|active|visited|before|after|placeholder|selection|focus-within)\b/g, '')
    .trim();
  if (!selector || selector.startsWith('@') || /^(from|to|\d+%)$/.test(selector)) return null;
  return selector;
}

/** Element the JavaScript currently being written refers to, if any. */
function currentJsSelector(js: string): string | null {
  const tail = js.slice(-1_500);
  const patterns: [RegExp, (value: string) => string][] = [
    [/getElementById\(\s*['"`]([\w-]+)['"`]\s*\)/g, (value) => `#${value}`],
    [/querySelector(?:All)?\(\s*['"`]([^'"`]+)['"`]\s*\)/g, (value) => value],
    [/getElementsByClassName\(\s*['"`]([\w-]+)['"`]\s*\)/g, (value) => `.${value.split(/\s+/)[0]}`],
  ];
  let best: { index: number; selector: string } | null = null;
  for (const [pattern, toSelector] of patterns) {
    for (const match of tail.matchAll(pattern)) {
      if (match.index !== undefined && (!best || match.index > best.index)) {
        best = { index: match.index, selector: toSelector(match[1]!) };
      }
    }
  }
  return best?.selector ?? null;
}

export function cursorTarget(files: LiveFile[], activeFile: string | null): CursorTarget {
  const file = activeFile ? files.find((entry) => normalize(entry.path) === normalize(activeFile)) : undefined;
  if (!file) return { mode: 'none', selector: null };
  if (/\.html?$/i.test(file.path)) return { mode: 'html', selector: null };
  if (/\.css$/i.test(file.path)) return { mode: 'css', selector: currentCssSelector(file.content) };
  if (/\.(m?js|ts)$/i.test(file.path)) return { mode: 'js', selector: currentJsSelector(file.content) };
  return { mode: 'none', selector: null };
}

/**
 * Builds the HTML of the page as written so far. Local stylesheets are inlined
 * (partial CSS is safe: unclosed rules are auto-closed). Scripts are kept but
 * never executed in the live view: the helper inserts the DOM via DOMParser,
 * which leaves scripts inert. The finished branch runs in the regular preview.
 */
export function buildLiveDocument(files: LiveFile[], activeFile: string | null): LiveDocument {
  const entry = pickEntry(files);
  const target = cursorTarget(files, activeFile);
  if (!entry) return { html: null, target };
  let html = entry.complete ? entry.content : trimPartialTag(entry.content);
  const byPath = new Map(files.map((file) => [normalize(file.path), file]));
  const used = new Set<string>();

  html = html.replace(/<link\b[^>]*rel=["']?stylesheet["']?[^>]*>/gi, (tag) => {
    const href = tag.match(/href=["']([^"']+)["']/i)?.[1];
    if (!href || /^(?:[a-z]+:)?\/\//i.test(href)) return '';
    const css = byPath.get(normalize(href.split(/[?#]/)[0] ?? ''));
    if (!css) return '';
    used.add(normalize(css.path));
    return `<style data-mh-from="${css.path}">${escapeStyle(css.content)}</style>`;
  });

  // CSS files the HTML does not link yet (or whose <link> is not written yet).
  const extra = files
    .filter((file) => /\.css$/i.test(file.path) && !used.has(normalize(file.path)))
    .map((file) => `<style data-mh-from="${file.path}">${escapeStyle(file.content)}</style>`)
    .join('');

  return { html: extra ? `${extra}${html}` : html, target };
}

function escapeAttr(value: string): string {
  return value.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!);
}

function sectionInner(html: string): string {
  return trimPartialTag(html)
    .replace(/<script\b[\s\S]*?(<\/script>|$)/gi, '')
    .replace(/<\/?(html|head|body)\b[^>]*>/gi, '')
    .replace(/<link\b[^>]*>/gi, '');
}

/**
 * One shared page for team mode: the planner's skeleton with every agent's
 * section filled in as far as it has been written, plus all section CSS.
 * Empty sections show a dashed placeholder (live view only).
 */
export function buildTeamDocument(
  plan: TeamPlan,
  agents: { id: string; liveFiles?: LiveFile[]; files: { path: string; content: string }[]; activeFile: string | null; color: string }[],
): TeamDocument {
  const targets: PlacedTarget[] = [];
  const styles: string[] = [plan.baseCss ?? ''];
  const sections = plan.sections.map((section) => {
    const agent = agents.find((entry) => entry.id === section.agentBranchId);
    const files: LiveFile[] = agent?.liveFiles?.length
      ? agent.liveFiles
      : (agent?.files ?? []).map((file) => ({ path: file.path, content: file.content, complete: true }));
    const html = files.find((file) => file.path.trim() === 'section.html')?.content ?? '';
    const css = files.find((file) => file.path.trim() === 'section.css')?.content ?? '';
    if (css) styles.push(css);
    if (agent) {
      const target = cursorTarget(files, agent.activeFile);
      targets.push({ ...target, mode: target.mode === 'none' ? 'html' : target.mode, id: agent.id, scope: `#sec-${section.id}` });
    }
    const inner = sectionInner(html);
    const color = agent?.color ?? '#c0482a';
    const pending = inner.trim() ? '' : ' data-mh-pending';
    return `<section id="sec-${section.id}" class="mh-section"${pending} data-title="${escapeAttr(section.title)}" style="--mh-owner:${escapeAttr(color)}">${inner}</section>`;
  });
  // Live view only: half-written pages often contain SVGs whose size rules are not written yet.
  const liveOnly = `svg{max-height:min(60vh,420px)}[data-mh-pending]{min-height:180px;margin:14px;border:2px dashed color-mix(in srgb,var(--mh-owner) 55%,transparent);border-radius:14px;display:grid;place-items:center}[data-mh-pending]::before{content:attr(data-title);font:600 14px/1.4 system-ui,sans-serif;color:var(--mh-owner);opacity:.8}`;
  const html = `<!doctype html><html lang="${plan.lang}"><head><meta charset="utf-8"><title>${escapeAttr(plan.name)}</title>${styles
    .map((css) => `<style>${escapeStyle(css)}</style>`)
    .join('')}<style>${liveOnly}</style></head><body><main>${sections.join('')}</main></body></html>`;
  return { html, targets };
}

const ROLE_FILE: Record<CrewRole, string> = {
  copy: 'page.html',
  design: 'styles.css',
  code: 'app.js',
  helper: 'polish.css',
};

export interface CrewAgentInput {
  id: string;
  role: CrewRole | undefined;
  liveFiles?: LiveFile[];
  files: { path: string; content: string }[];
  activeFile: string | null;
}

function agentFile(agent: CrewAgentInput | undefined, role: CrewRole): LiveFile | null {
  if (!agent) return null;
  const files: LiveFile[] = agent.liveFiles?.length
    ? agent.liveFiles
    : agent.files.map((file) => ({ path: file.path, content: file.content, complete: true }));
  return files.find((file) => file.path.trim() === ROLE_FILE[role]) ?? null;
}

/**
 * Crew mode: ONE page built by roles at the same time — the copywriter's
 * HTML, the designer's CSS and the helper's polish layered together. Until the
 * copywriter has written anything, the contract's sections stand in as empty
 * placeholders so the designer's work is already visible.
 */
export function buildCrewDocument(crew: CrewState, agents: CrewAgentInput[]): TeamDocument {
  if (!crew.contract) return { html: null, targets: [] };
  // For each role the most recent agent holding it (a helper may have taken over).
  const byRole = (role: CrewRole) => [...agents].reverse().find((agent) => agent.role === role && agentFile(agent, role)?.content) ?? [...agents].reverse().find((agent) => agent.role === role);
  const copy = agentFile(byRole('copy'), 'copy');
  const design = agentFile(byRole('design'), 'design');
  const helper = agentFile(byRole('helper'), 'helper');
  let body = copy?.content ? sectionInner(copy.content).replace(/<style\b[\s\S]*?(<\/style>|$)/gi, '') : '';
  body = body.replace(/asset:([a-z0-9-]+)/gi, (whole, key: string) => crew.images.find((image) => image.key === key)?.dataUri ?? whole);
  if (!body.trim()) {
    body = crew.contract.sections
      .map((section) => `<section id="${escapeAttr(section.id)}" data-mh-pending data-title="${escapeAttr(section.title)}" style="--mh-owner:#888"></section>`)
      .join('');
  }
  const liveOnly = `svg{max-height:min(60vh,420px)}[data-mh-pending]{min-height:160px;margin:14px;border:2px dashed color-mix(in srgb,var(--mh-owner) 55%,transparent);border-radius:14px;display:grid;place-items:center}[data-mh-pending]::before{content:attr(data-title);font:600 14px/1.4 system-ui,sans-serif;color:var(--mh-owner);opacity:.8}`;
  const styles = [crew.baseCss, design?.content ?? '', helper?.content ?? ''];
  const html = `<!doctype html><html lang="${crew.contract.lang}"><head><meta charset="utf-8"><title>${escapeAttr(crew.contract.name)}</title>${styles
    .map((css) => `<style>${escapeStyle(css)}</style>`)
    .join('')}<style>${liveOnly}</style></head><body>${body}</body></html>`;

  const targets: PlacedTarget[] = [];
  for (const agent of agents) {
    if (!agent.role) continue;
    const file = agentFile(agent, agent.role);
    const target = file ? cursorTarget([file], agent.activeFile ?? file.path) : { mode: 'none' as const, selector: null };
    targets.push({ ...target, mode: target.mode === 'none' ? 'html' : target.mode, id: agent.id, scope: null });
  }
  return { html, targets };
}

/** Script that runs inside the sandboxed frame. It only talks to its parent. */
const HELPER = `(() => {
  const SKIP = new Set(['SCRIPT','STYLE','LINK','META','TITLE','HEAD','NOSCRIPT','TEMPLATE','BR']);
  let targets = [];
  let fit = false;
  let lastKey = '';
  function lastText(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (node) => {
        const parent = node.parentElement;
        if (!parent || SKIP.has(parent.tagName)) return NodeFilter.FILTER_REJECT;
        return node.nodeValue && node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
      },
    });
    let last = null;
    while (walker.nextNode()) last = walker.currentNode;
    return last;
  }
  function lastElement(root) {
    let node = root;
    for (;;) {
      let child = node.lastElementChild;
      while (child && SKIP.has(child.tagName)) child = child.previousElementSibling;
      if (!child) return node;
      node = child;
    }
  }
  function visibleRect(element) {
    let current = element;
    let rect = current.getBoundingClientRect();
    while (rect.width === 0 && rect.height === 0 && current.parentElement) {
      current = current.parentElement;
      rect = current.getBoundingClientRect();
    }
    return rect;
  }
  function point(target) {
    const body = document.body;
    if (!body) return null;
    let root = body;
    if (target.scope) {
      try { root = document.querySelector(target.scope) || body; } catch (error) { root = body; }
    }
    if (target.selector) {
      try {
        const element = document.querySelector(target.selector);
        if (element) {
          const rect = visibleRect(element);
          return { x: rect.left + Math.min(rect.width / 2, 40), y: rect.top + Math.min(rect.height / 2, 24), h: 18, kind: 'element' };
        }
      } catch (error) { /* invalid selector from partial code */ }
    }
    if (target.mode === 'html' || target.mode === 'none' || target.selector || target.scope) {
      const text = lastText(root);
      if (text) {
        const range = document.createRange();
        range.setStart(text, Math.max(0, text.length - 1));
        range.setEnd(text, text.length);
        const rects = range.getClientRects();
        const rect = rects[rects.length - 1];
        if (rect) return { x: rect.right, y: rect.top, h: rect.height || 16, kind: 'text' };
      }
      const rect = visibleRect(root === body ? lastElement(body) : root);
      return root === body
        ? { x: rect.left + 8, y: rect.bottom - 16, h: 16, kind: 'element' }
        : { x: rect.left + Math.min(rect.width / 2, 120), y: rect.top + Math.min(rect.height / 2, 70), h: 16, kind: 'element' };
    }
    return null;
  }
  function report() {
    const points = {};
    for (const target of targets) {
      const p = point(target);
      if (p) points[target.id] = { x: p.x, y: p.y + (fit ? scrollY : 0), h: p.h, kind: p.kind };
    }
    const ids = Object.keys(points);
    // A single writer is followed by scrolling; a team view shows the whole page instead.
    if (!fit && ids.length === 1) {
      const p = points[ids[0]];
      if (p.y > innerHeight - 40 || p.y < 0) {
        scrollTo({ top: Math.max(0, scrollY + p.y - innerHeight * 0.6), behavior: 'smooth' });
      }
    }
    const docHeight = Math.max(document.documentElement.scrollHeight, document.body ? document.body.scrollHeight : 0);
    const key = JSON.stringify(points) + ':' + Math.round(scrollY) + ':' + docHeight;
    if (key === lastKey) return;
    lastKey = key;
    parent.postMessage({ __mh: 'cursors', points, docHeight }, '*');
  }
  addEventListener('scroll', () => { lastKey = ''; report(); }, { passive: true });
  addEventListener('resize', () => { lastKey = ''; report(); });
  addEventListener('message', (event) => {
    if (event.source !== parent || !event.data || event.data.__mh !== 'render') return;
    targets = Array.isArray(event.data.targets) ? event.data.targets : targets;
    fit = Boolean(event.data.fit);
    if (typeof event.data.html === 'string') {
      const doc = new DOMParser().parseFromString(event.data.html, 'text/html');
      document.querySelectorAll('[data-mh-live]').forEach((node) => node.remove());
      for (const node of Array.from(doc.head.children)) {
        if (node.tagName === 'SCRIPT' || node.tagName === 'BASE' || (node.tagName === 'META' && node.getAttribute('http-equiv'))) continue;
        const copy = document.importNode(node, true);
        copy.setAttribute('data-mh-live', '');
        document.head.appendChild(copy);
      }
      for (const attr of Array.from(doc.documentElement.attributes)) document.documentElement.setAttribute(attr.name, attr.value);
      document.body.replaceWith(document.importNode(doc.body, true));
    }
    lastKey = '';
    requestAnimationFrame(report);
  });
  parent.postMessage({ __mh: 'ready' }, '*');
})();`;

const RUN_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'";

/**
 * A finished static branch as one self-contained document for a sandboxed
 * iframe (srcdoc): local stylesheets and scripts are inlined, so the preview
 * needs no network request or cookie and its scripts run (isolated: opaque
 * origin, CSP connect-src 'none'). Returns null when there is no HTML entry.
 */
export function buildStaticDocument(files: { path: string; content: string }[], entry: string): string | null {
  const byPath = new Map(files.map((file) => [normalize(file.path), file.content]));
  const entryHtml = byPath.get(normalize(entry));
  if (entryHtml === undefined || !/\.html?$/i.test(entry)) return null;
  const local = (ref: string) => {
    if (/^(?:[a-z]+:)?\/\//i.test(ref) || ref.startsWith('data:')) return undefined;
    return byPath.get(normalize(ref.split(/[?#]/)[0] ?? ''));
  };
  let html = entryHtml.replace(/<link\b[^>]*rel=["']?stylesheet["']?[^>]*>/gi, (tag) => {
    const href = tag.match(/href=["']([^"']+)["']/i)?.[1];
    const css = href ? local(href) : undefined;
    return css === undefined ? tag : `<style>${escapeStyle(css)}</style>`;
  });
  html = html.replace(/<script\b([^>]*?)\bsrc=["']([^"']+)["']([^>]*)><\/script>/gi, (tag, before: string, src: string, after: string) => {
    const js = local(src);
    if (js === undefined) return tag;
    const type = /type=["']module["']/i.test(`${before}${after}`) ? ' type="module"' : '';
    return `<script${type}>${js.replace(/<\/script/gi, '<\\/script')}</script>`;
  });
  const meta = `<meta http-equiv="Content-Security-Policy" content="${RUN_CSP}">`;
  return /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (head) => `${head}${meta}`) : `${meta}${html}`;
}

export function liveShell(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"><meta name="viewport" content="width=device-width, initial-scale=1"><script>${HELPER}</script></head><body></body></html>`;
}
