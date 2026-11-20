import { Script } from 'node:vm';
import type { BranchFile, LlmMessage, TeamPlan, TeamSection } from '../types.js';
import { extractJsonValue, extractLiveFiles } from './parser.js';
import { makeBranchFile } from './workspace.js';

/**
 * Team mode: several models build ONE page together. A planner splits the
 * page into sections and fixes shared design tokens; each agent writes only
 * its own section; the director merges the parts into one static site.
 */

const SECTION_FILES = ['section.html', 'section.css', 'section.js'] as const;

const DEFAULT_PALETTE: TeamPlan['palette'] = {
  bg: '#0f1115',
  surface: '#181b22',
  text: '#eef1f6',
  muted: '#9aa3b2',
  accent: '#c8ff4d',
  accentText: '#0b0d0c',
};

const FALLBACK_SECTIONS: Omit<TeamSection, 'agentBranchId'>[] = [
  { id: 'hero', title: 'Первый экран', task: 'Заголовок, подзаголовок и главная кнопка действия по брифу.' },
  { id: 'main', title: 'Основное содержимое', task: 'Главная часть по брифу: карточки, список, функции или контент.' },
  { id: 'finale', title: 'Финальный блок', task: 'Призыв к действию, контакты и подвал страницы.' },
];

function isColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(value.trim());
}

function slug(value: unknown, fallback: string): string {
  const clean = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return /^[a-z][a-z0-9-]*$/.test(clean) ? clean : fallback;
}

function clip(value: unknown, max: number, fallback: string): string {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return text ? text.slice(0, max) : fallback;
}

export function fallbackPlan(brief: string, agentBranchIds: string[]): TeamPlan {
  const sections = (agentBranchIds.length >= 3 ? FALLBACK_SECTIONS : [FALLBACK_SECTIONS[0]!, FALLBACK_SECTIONS[1]!]).map(
    (section, index) => ({
      ...section,
      task: agentBranchIds.length < 3 && index === 1 ? `${section.task} В конце — контакты и подвал.` : section.task,
      agentBranchId: agentBranchIds[index]!,
    }),
  );
  return {
    name: clip(brief.split(/[.!?\n]/)[0], 60, 'Новый сайт'),
    lang: /[а-яё]/i.test(brief) ? 'ru' : 'en',
    font: 'sans',
    palette: { ...DEFAULT_PALETTE },
    sections,
    planner: 'fallback',
  };
}

export function buildPlanMessages(brief: string, count: number): LlmMessage[] {
  return [
    {
      role: 'system',
      content: `You are the lead of a team of ${count} AI developers who will build ONE single-page website together.
Split the page into exactly ${count} vertical sections, one per developer, in page order, and pick shared design tokens.
Return ONLY JSON, no markdown:
{"name":"short site name","lang":"ru|en","font":"sans|serif|mono",
 "palette":{"bg":"#hex","surface":"#hex","text":"#hex","muted":"#hex","accent":"#hex","accentText":"#hex"},
 "sections":[{"id":"lowercase-slug","title":"short title","task":"one or two sentences: exactly what this section must contain"}]}
Rules: readable contrast; ids unique, a-z and dashes; tasks must not overlap; the last section ends the page (contacts/footer).`,
    },
    { role: 'user', content: `Brief:\n<<<BRIEF\n${brief}\nBRIEF>>>` },
  ];
}

export function parsePlan(raw: string, brief: string, agentBranchIds: string[], plannerLabel: string): TeamPlan | null {
  const value = extractJsonValue(raw) as
    | { name?: unknown; lang?: unknown; font?: unknown; palette?: Record<string, unknown>; sections?: unknown }
    | null;
  if (!value || !Array.isArray(value.sections)) return null;
  const rawSections = value.sections.filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object');
  if (rawSections.length < agentBranchIds.length) return null;
  const used = new Set<string>();
  const sections: TeamSection[] = agentBranchIds.map((agentBranchId, index) => {
    const entry = rawSections[index]!;
    let id = slug(entry.id, `part-${index + 1}`);
    while (used.has(id)) id = `${id}-${index + 1}`;
    used.add(id);
    return {
      id,
      title: clip(entry.title, 60, `Блок ${index + 1}`),
      task: clip(entry.task, 400, 'Содержимое блока по брифу.'),
      agentBranchId,
    };
  });
  const palette = { ...DEFAULT_PALETTE };
  for (const key of Object.keys(palette) as (keyof TeamPlan['palette'])[]) {
    const candidate = value.palette?.[key];
    if (isColor(candidate)) palette[key] = candidate.trim();
  }
  const font = value.font === 'serif' || value.font === 'mono' ? value.font : 'sans';
  return {
    name: clip(value.name, 60, fallbackPlan(brief, agentBranchIds).name),
    lang: value.lang === 'en' ? 'en' : 'ru',
    font,
    palette,
    sections,
    planner: plannerLabel,
  };
}

const FONT_STACK: Record<TeamPlan['font'], string> = {
  sans: 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: 'ui-monospace, "Cascadia Code", Consolas, monospace',
};

export function baseCss(plan: TeamPlan): string {
  const p = plan.palette;
  return `:root {
  --bg: ${p.bg};
  --surface: ${p.surface};
  --text: ${p.text};
  --muted: ${p.muted};
  --accent: ${p.accent};
  --accent-text: ${p.accentText};
  --radius: 14px;
  --font: ${FONT_STACK[plan.font]};
}
*, *::before, *::after { box-sizing: border-box; }
html { scroll-behavior: smooth; }
body { margin: 0; background: var(--bg); color: var(--text); font-family: var(--font); line-height: 1.55; }
img, svg { max-width: 100%; height: auto; }
a { color: var(--accent); }
.mh-section { padding: clamp(40px, 7vw, 88px) clamp(18px, 5vw, 64px); }
.mh-section > * { max-width: 1120px; margin-inline: auto; }
`;
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!);
}

/** Section markup: drops wrappers a model may add and any inline scripts. */
export function cleanSectionHtml(html: string): string {
  let output = html;
  const body = output.match(/<body[^>]*>([\s\S]*?)(<\/body>|$)/i);
  if (body) output = body[1] ?? '';
  return output
    .replace(/<script\b[\s\S]*?(<\/script>|$)/gi, '')
    .replace(/<\/?(html|head|body)\b[^>]*>/gi, '')
    .replace(/<link\b[^>]*>/gi, '')
    .trim();
}

export function skeletonHtml(plan: TeamPlan, inner: Record<string, string> = {}, withScript = true): string {
  const sections = plan.sections
    .map(
      (section) =>
        `  <section id="sec-${section.id}" class="mh-section" data-title="${escapeHtml(section.title)}">\n${inner[section.id] ?? ''}\n  </section>`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="${plan.lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(plan.name)}</title>
  <link rel="stylesheet" href="styles.css" />
</head>
<body>
<main>
${sections}
</main>
${withScript ? '<script src="app.js"></script>\n' : ''}</body>
</html>
`;
}

export function buildSectionMessages(brief: string, plan: TeamPlan, section: TeamSection, modelLabel: string): LlmMessage[] {
  const others = plan.sections
    .filter((entry) => entry.id !== section.id)
    .map((entry) => `- #sec-${entry.id} «${entry.title}»: ${entry.task}`)
    .join('\n');
  return [
    {
      role: 'system',
      content: `You are ${modelLabel}, one developer in a team building ONE single-page website together.
You own exactly one section of the page: <section id="sec-${section.id}">. Teammates write the other sections at the same time.
The page already provides these CSS variables: --bg, --surface, --text, --muted, --accent, --accent-text, --radius, --font. Use them so the page looks like one site.
Return ONLY one JSON object, no markdown, files in this order:
{"files":[
 {"path":"section.html","content":"inner HTML of your section only (no <section>, <html>, <head>, <body>, <script> or <link>)"},
 {"path":"section.css","content":"CSS where EVERY selector starts with #sec-${section.id}"},
 {"path":"section.js","content":"plain JavaScript that only touches elements inside document.getElementById('sec-${section.id}'); empty string if not needed"}
]}
Rules: polished, responsive, accessible; no external URLs, fonts, images or network requests; inline SVG is fine; escape JSON strings correctly; write content in the language of the brief.`,
    },
    {
      role: 'user',
      content: `Brief for the whole site:
<<<BRIEF
${brief}
BRIEF>>>

Site name: ${plan.name}
YOUR section #sec-${section.id} «${section.title}»: ${section.task}

Teammates' sections (do NOT build these):
${others || '- none'}`,
    },
  ];
}

export interface SectionPart {
  html: string;
  css: string;
  js: string;
}

/** Reads one agent's finished answer. Returns null when the HTML part is missing. */
export function parseSectionPart(raw: string): SectionPart | null {
  const files = extractLiveFiles(raw);
  const get = (name: (typeof SECTION_FILES)[number]) => files.find((file) => file.path.trim() === name);
  const html = get('section.html');
  if (!html?.complete || !html.content.trim()) return null;
  const css = get('section.css');
  const js = get('section.js');
  return {
    html: cleanSectionHtml(html.content),
    css: css?.complete ? css.content : '',
    js: js?.complete ? js.content : '',
  };
}

/** True when the code parses; it is compiled, never run. */
export function isValidScript(code: string): boolean {
  try {
    new Script(code);
    return true;
  } catch {
    return false;
  }
}

export function mergeTeam(plan: TeamPlan, parts: Record<string, SectionPart | null>): { files: BranchFile[]; problems: string[] } {
  const problems: string[] = [];
  const inner: Record<string, string> = {};
  const css: string[] = [baseCss(plan)];
  const js: string[] = ["'use strict';"];
  for (const section of plan.sections) {
    const part = parts[section.id];
    if (!part) {
      problems.push(`Блок «${section.title}» не был написан`);
      continue;
    }
    inner[section.id] = part.html;
    if (part.css.trim()) css.push(`/* ── #sec-${section.id} · ${section.title} ── */\n${part.css.trim()}\n`);
    if (part.js.trim()) {
      const block = `(() => {\n  try {\n${part.js.trim()}\n  } catch (error) {\n    console.error('[sec-${section.id}]', error);\n  }\n})();`;
      if (isValidScript(block)) js.push(`/* ── #sec-${section.id} · ${section.title} ── */\n${block}\n`);
      else problems.push(`JS блока «${section.title}» не прошёл синтаксис и не подключён`);
    }
  }
  return {
    files: [
      makeBranchFile('index.html', skeletonHtml(plan, inner)),
      makeBranchFile('styles.css', css.join('\n')),
      makeBranchFile('app.js', js.join('\n')),
    ],
    problems,
  };
}
