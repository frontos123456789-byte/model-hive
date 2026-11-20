import type { LiveFile } from '../types';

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

export interface LiveDocument {
  html: string | null;
  target: CursorTarget;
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
  const start = Math.max(before.lastIndexOf('}'), before.lastIndexOf(';'), before.lastIndexOf('*/'));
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

/** Script that runs inside the sandboxed frame. It only talks to its parent. */
const HELPER = `(() => {
  const SKIP = new Set(['SCRIPT','STYLE','LINK','META','TITLE','HEAD','NOSCRIPT','TEMPLATE','BR']);
  let target = { mode: 'none', selector: null };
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
  function point() {
    const body = document.body;
    if (!body) return null;
    if (target.selector) {
      try {
        const element = document.querySelector(target.selector);
        if (element) {
          const rect = visibleRect(element);
          return { x: rect.left + Math.min(rect.width / 2, 40), y: rect.top + Math.min(rect.height / 2, 24), h: 18, kind: 'element' };
        }
      } catch (error) { /* invalid selector from partial code */ }
    }
    if (target.mode === 'html' || target.mode === 'none' || target.selector) {
      const text = lastText(body);
      if (text) {
        const range = document.createRange();
        range.setStart(text, Math.max(0, text.length - 1));
        range.setEnd(text, text.length);
        const rects = range.getClientRects();
        const rect = rects[rects.length - 1];
        if (rect) return { x: rect.right, y: rect.top, h: rect.height || 16, kind: 'text' };
      }
      const element = lastElement(body);
      const rect = visibleRect(element);
      return { x: rect.left + 8, y: rect.bottom - 16, h: 16, kind: 'element' };
    }
    return null;
  }
  function report() {
    const p = point();
    if (!p) return;
    if (p.y > innerHeight - 40 || p.y < 0) {
      scrollTo({ top: Math.max(0, scrollY + p.y - innerHeight * 0.6), behavior: 'smooth' });
    }
    const key = Math.round(p.x) + ':' + Math.round(p.y) + ':' + Math.round(scrollY);
    if (key === lastKey) return;
    lastKey = key;
    parent.postMessage({ __mh: 'cursor', x: p.x, y: p.y, h: p.h, kind: p.kind }, '*');
  }
  addEventListener('scroll', () => { lastKey = ''; report(); }, { passive: true });
  addEventListener('message', (event) => {
    if (event.source !== parent || !event.data || event.data.__mh !== 'render') return;
    target = event.data.target || target;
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

export function liveShell(): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}"><meta name="viewport" content="width=device-width, initial-scale=1"><script>${HELPER}</script></head><body></body></html>`;
}
