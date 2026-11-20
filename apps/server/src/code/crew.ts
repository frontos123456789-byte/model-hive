import { Script } from 'node:vm';
import type { BranchFile, CrewContract, CrewImage, CrewMessage, CrewRole, LlmMessage } from '../types.js';
import { extractJsonValue, extractLiveFiles } from './parser.js';
import { makeBranchFile } from './workspace.js';

/**
 * Crew mode: agents first talk in a shared sandbox and split ROLES (text,
 * design, functionality, helper), then all of them work on the SAME page at
 * once — each one owns a layer of it, not a region.
 */

export const ROLE_ORDER: CrewRole[] = ['copy', 'design', 'code', 'helper'];

export const ROLE_INFO: Record<CrewRole, { title: string; word: string; file: string }> = {
  copy: { title: 'Текст и структура', word: 'текст', file: 'page.html' },
  design: { title: 'Дизайн', word: 'дизайн', file: 'styles.css' },
  code: { title: 'Функционал', word: 'функционал', file: 'app.js' },
  helper: { title: 'Помощник', word: 'помощь', file: 'polish.css' },
};

const ROLE_PATTERNS: [CrewRole, RegExp][] = [
  ['copy', /текст|копирайт|контент|структур|copy|content/i],
  ['design', /дизайн|стил|css|визуал|design/i],
  ['code', /функционал|javascript|\bjs\b|логик|скрипт|интерактив|code|functional/i],
  ['helper', /помощ|подстрах|помога|адаптив|helper|backup/i],
];

export function rolesFor(count: number): CrewRole[] {
  return count >= 4 ? ROLE_ORDER : count === 3 ? ['copy', 'design', 'code'] : ['copy', 'design'];
}

/** The role an agent asked for in its own words, if any is recognisable. */
export function roleFromText(text: string): CrewRole | null {
  let best: { role: CrewRole; index: number } | null = null;
  for (const [role, pattern] of ROLE_PATTERNS) {
    const match = pattern.exec(text);
    if (match && (!best || match.index < best.index)) best = { role, index: match.index };
  }
  return best?.role ?? null;
}

/**
 * First come, first served on what each agent asked for; anyone left gets
 * the next free role in the default order.
 */
export function assignRoles(agentIds: string[], requests: Record<string, CrewRole | null>): Record<string, CrewRole> {
  const available = rolesFor(agentIds.length);
  const taken = new Set<CrewRole>();
  const result: Record<string, CrewRole> = {};
  for (const id of agentIds) {
    const wanted = requests[id];
    if (wanted && available.includes(wanted) && !taken.has(wanted)) {
      result[id] = wanted;
      taken.add(wanted);
    }
  }
  for (const id of agentIds) {
    if (result[id]) continue;
    const next = available.find((role) => !taken.has(role));
    if (!next) continue;
    result[id] = next;
    taken.add(next);
  }
  return result;
}

export function buildLobbyMessages(
  brief: string,
  modelLabel: string,
  roles: CrewRole[],
  chat: CrewMessage[],
): LlmMessage[] {
  const menu = roles.map((role) => `«${ROLE_INFO[role].word}» — ${roleDuty(role)}`).join('; ');
  const transcript = chat.length
    ? chat.map((message) => `${message.author}: ${message.text}`).join('\n')
    : '(вы говорите первым)';
  return [
    {
      role: 'system',
      content: `Ты — ${modelLabel}, ИИ-разработчик. Команда из ${roles.length} агентов собралась в общей песочнице перед тем, как вместе собрать ОДИН сайт. Роли: ${menu}.
Ответь по-русски от первого лица, 1–2 коротких предложения: какую роль берёшь (назови её одним из слов: ${roles.map((role) => ROLE_INFO[role].word).join(', ')}) и одну конкретную идею для сайта. Не бери роль, которую уже занял другой агент. Без markdown.`,
    },
    { role: 'user', content: `Задача от пользователя: ${brief}\n\nЧат песочницы:\n${transcript}` },
  ];
}

export function roleDuty(role: CrewRole): string {
  switch (role) {
    case 'copy':
      return 'пишет все тексты и HTML-структуру страницы';
    case 'design':
      return 'пишет весь CSS: цвета, сетку, типографику';
    case 'code':
      return 'пишет JavaScript: интерактивность и поведение';
    case 'helper':
      return 'доводит адаптив и доступность, подхватывает упавшую роль';
  }
}

export function cleanLobbyReply(text: string): string {
  return text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/[*_`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 320);
}

const DEFAULT_PALETTE: CrewContract['palette'] = {
  bg: '#fbfaf7',
  surface: '#ffffff',
  text: '#16181d',
  muted: '#5f6673',
  accent: '#1f6feb',
  accentText: '#ffffff',
};

function isColor(value: unknown): value is string {
  return typeof value === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(value.trim());
}

function slug(value: unknown, fallback: string): string {
  const clean = String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32);
  return /^[a-z][a-z0-9-]*$/.test(clean) ? clean : fallback;
}

function clip(value: unknown, max: number, fallback = ''): string {
  const text = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  return text ? text.slice(0, max) : fallback;
}

export function fallbackContract(brief: string): CrewContract {
  return {
    name: clip(brief.split(/[.!?\n:]/)[0], 60, 'Новый сайт'),
    lang: /[а-яё]/i.test(brief) ? 'ru' : 'en',
    font: 'sans',
    palette: { ...DEFAULT_PALETTE },
    sections: [
      { id: 'hero', title: 'Первый экран', content: 'Заголовок, подзаголовок, главная кнопка, фото' },
      { id: 'features', title: 'Что мы предлагаем', content: 'Три карточки с короткими описаниями' },
      { id: 'contact', title: 'Контакты', content: 'Призыв к действию, контакты, подвал' },
    ],
    classes: [
      { name: 'container', purpose: 'ограничитель ширины' },
      { name: 'hero', purpose: 'первый экран' },
      { name: 'hero-title', purpose: 'главный заголовок' },
      { name: 'hero-text', purpose: 'подзаголовок' },
      { name: 'btn', purpose: 'кнопка' },
      { name: 'cards', purpose: 'сетка карточек' },
      { name: 'card', purpose: 'карточка' },
      { name: 'photo', purpose: 'фотография' },
      { name: 'footer', purpose: 'подвал' },
    ],
    interactions: [{ id: 'cta', behavior: 'по клику плавно прокручивает к контактам' }],
    images: [{ key: 'hero', query: brief.replace(/[^a-zA-Zа-яА-ЯёЁ\s]/g, ' ').trim().slice(0, 60), alt: 'Фото к первому экрану' }],
    planner: 'fallback',
  };
}

export function buildContractMessages(brief: string, chat: CrewMessage[]): LlmMessage[] {
  return [
    {
      role: 'system',
      content: `You are the director of an AI team that will build ONE single-page website. Copywriter writes HTML+text, designer writes CSS, developer writes JS — at the SAME time, so they need one shared contract.
Return ONLY JSON, no markdown:
{"name":"site name","lang":"ru|en","font":"sans|serif|mono",
 "palette":{"bg":"#hex","surface":"#hex","text":"#hex","muted":"#hex","accent":"#hex","accentText":"#hex"},
 "sections":[{"id":"slug","title":"short","content":"what goes there"}],
 "classes":[{"name":"css-class","purpose":"what element"}],
 "interactions":[{"id":"element-id","behavior":"what JS does"}],
 "images":[{"key":"slug","query":"2-4 english words to search a free photo","alt":"alt text in site language"}]}
Rules: 3-6 sections; 8-18 classes covering every element type the page needs; 1-4 interactions on element ids; 0-3 images; readable contrast; a tasteful, non-generic visual direction.`,
    },
    {
      role: 'user',
      content: `Brief:\n${brief}\n\nTeam discussion:\n${chat.map((message) => `${message.author}: ${message.text}`).join('\n')}`,
    },
  ];
}

export function parseContract(raw: string, brief: string, plannerLabel: string): CrewContract | null {
  const value = extractJsonValue(raw) as Record<string, unknown> | null;
  if (!value || !Array.isArray(value.sections) || !Array.isArray(value.classes)) return null;
  const used = new Set<string>();
  const sections = (value.sections as unknown[])
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object')
    .slice(0, 6)
    .map((entry, index) => {
      let id = slug(entry.id, `section-${index + 1}`);
      while (used.has(id)) id = `${id}-${index + 1}`;
      used.add(id);
      return { id, title: clip(entry.title, 60, `Блок ${index + 1}`), content: clip(entry.content, 240, '') };
    });
  if (sections.length < 2) return null;
  const classes = (value.classes as unknown[])
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object')
    .slice(0, 18)
    .map((entry, index) => ({ name: slug(entry.name, `c-${index + 1}`), purpose: clip(entry.purpose, 120, '') }));
  const interactions = (Array.isArray(value.interactions) ? value.interactions : [])
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object')
    .slice(0, 4)
    .map((entry, index) => ({ id: slug(entry.id, `action-${index + 1}`), behavior: clip(entry.behavior, 200, '') }));
  const images = (Array.isArray(value.images) ? value.images : [])
    .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object')
    .slice(0, 3)
    .map((entry, index) => ({
      key: slug(entry.key, `img-${index + 1}`),
      query: clip(entry.query, 60, '').replace(/[^\p{L}\p{N}\s-]/gu, ''),
      alt: clip(entry.alt, 140, ''),
    }))
    .filter((image) => image.query);
  const palette = { ...DEFAULT_PALETTE };
  const rawPalette = (value.palette ?? {}) as Record<string, unknown>;
  for (const key of Object.keys(palette) as (keyof CrewContract['palette'])[]) {
    if (isColor(rawPalette[key])) palette[key] = String(rawPalette[key]).trim();
  }
  return {
    name: clip(value.name, 60, fallbackContract(brief).name),
    lang: value.lang === 'en' ? 'en' : 'ru',
    font: value.font === 'serif' || value.font === 'mono' ? value.font : 'sans',
    palette,
    sections,
    classes,
    interactions,
    images,
    planner: plannerLabel,
  };
}

const FONT_STACK: Record<CrewContract['font'], string> = {
  sans: '"Inter", system-ui, -apple-system, "Segoe UI", Roboto, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: 'ui-monospace, "Cascadia Code", Consolas, monospace',
};

export function crewBaseCss(contract: CrewContract): string {
  const p = contract.palette;
  return `:root {
  --bg: ${p.bg};
  --surface: ${p.surface};
  --text: ${p.text};
  --muted: ${p.muted};
  --accent: ${p.accent};
  --accent-text: ${p.accentText};
  --radius: 14px;
  --font: ${FONT_STACK[contract.font]};
}
*, *::before, *::after { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font-family: var(--font); line-height: 1.6; }
img { max-width: 100%; height: auto; display: block; }
.mh-credits { font-size: 12px; color: var(--muted); padding: 16px; text-align: center; }
`;
}

function contractText(contract: CrewContract, images: CrewImage[]): string {
  return JSON.stringify(
    {
      name: contract.name,
      lang: contract.lang,
      cssVariables: ['--bg', '--surface', '--text', '--muted', '--accent', '--accent-text', '--radius', '--font'],
      sections: contract.sections,
      classes: contract.classes,
      interactions: contract.interactions,
      images: images.map((image) => ({ src: `asset:${image.key}`, alt: image.alt })),
    },
    null,
    1,
  );
}

const ROLE_TASK: Record<CrewRole, (contract: CrewContract) => string> = {
  copy: () =>
    `You are the COPYWRITER. Write the full content of <body> as page.html: every section from the contract in order, as <section id="..."> with real, specific, well-written text in the site language. Use ONLY the contract classes and ids (interactions ids must exist on the right elements). Use ONLY the photos listed in the contract "images" as <img src="asset:KEY" alt="..." class="photo"> with exactly those keys; if the list is empty, use no <img> at all (inline SVG or CSS shapes are fine). No <html>, <head>, <body>, <script>, <style> or <link>.`,
  design: () =>
    `You are the DESIGNER. Write styles.css that styles the contract sections, classes and ids: layout, spacing, typography, colors via the CSS variables, hover states. Assume the HTML uses exactly the contract classes. Mobile-first, modern, not generic. No @import, no external fonts or URLs.`,
  code: () =>
    `You are the DEVELOPER. Write app.js: implement every contract interaction with plain JavaScript. Elements may be missing: guard every lookup (if (!el) return). No external libraries, no network requests, no eval.`,
  helper: () =>
    `You are the HELPER. While the others work, write polish.css: responsive rules (@media (max-width: 720px)), :focus-visible styles, prefers-reduced-motion, subtle transitions — for the contract classes only. Do not restyle colors or fonts.`,
};

export function buildRoleMessages(
  brief: string,
  role: CrewRole,
  contract: CrewContract,
  images: CrewImage[],
  chat: CrewMessage[],
  modelLabel: string,
): LlmMessage[] {
  const file = ROLE_INFO[role].file;
  return [
    {
      role: 'system',
      content: `${ROLE_TASK[role](contract)}
You are ${modelLabel}. Teammates are writing the other layers of the SAME page right now, following the same contract.
Return ONLY one JSON object, no markdown: {"files":[{"path":"${file}","content":"..."}]}
Escape JSON strings correctly.`,
    },
    {
      role: 'user',
      content: `User brief: ${brief}

Shared contract (all agents follow it):
${contractText(contract, images)}

Team discussion:
${chat.map((message) => `${message.author}: ${message.text}`).join('\n')}`,
    },
  ];
}

/** The finished file of a role, or null if the answer is unusable. */
export function parseRoleOutput(raw: string, role: CrewRole): string | null {
  const file = extractLiveFiles(raw).find((entry) => entry.path.trim() === ROLE_INFO[role].file);
  if (!file?.complete || !file.content.trim()) return null;
  return file.content;
}

export function cleanPageHtml(html: string): string {
  let output = html;
  const body = output.match(/<body[^>]*>([\s\S]*?)(<\/body>|$)/i);
  if (body) output = body[1] ?? '';
  return output
    .replace(/<script\b[\s\S]*?(<\/script>|$)/gi, '')
    .replace(/<style\b[\s\S]*?(<\/style>|$)/gi, '')
    .replace(/<\/?(html|head|body)\b[^>]*>/gi, '')
    .replace(/<link\b[^>]*>/gi, '')
    .trim();
}

export function cleanCss(css: string): string {
  return css.replace(/@import[^;]*;/gi, '').replace(/url\(\s*['"]?(?:https?:)?\/\/[^)]*\)/gi, 'none');
}

export function isValidScript(code: string): boolean {
  try {
    new Script(code);
    return true;
  } catch {
    return false;
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!);
}

/**
 * Swaps asset:KEY for the downloaded photo. Images whose key has no photo
 * (none found, or the model invented a key) are dropped instead of leaving a
 * broken <img> on the page.
 */
export function replaceAssets(html: string, images: CrewImage[]): string {
  const withoutMissing = html.replace(/<img\b[^>]*\bsrc=["']asset:([a-z0-9-]+)["'][^>]*>/gi, (tag, key: string) =>
    images.some((image) => image.key === key) ? tag : '',
  );
  return withoutMissing.replace(/asset:([a-z0-9-]+)/gi, (whole, key: string) => images.find((image) => image.key === key)?.dataUri ?? whole);
}

export function creditsHtml(images: CrewImage[]): string {
  if (!images.length) return '';
  const items = images
    .map((image) => `${escapeHtml(image.title)} — ${escapeHtml(image.author)}, ${escapeHtml(image.license)} (<a href="${escapeHtml(image.source)}">Wikimedia Commons</a>)`)
    .join('; ');
  return `<p class="mh-credits">Фото: ${items}</p>`;
}

export function mergeCrew(
  contract: CrewContract,
  parts: Partial<Record<CrewRole, string | null>>,
  images: CrewImage[],
): { files: BranchFile[]; problems: string[] } {
  const problems: string[] = [];
  const body = parts.copy ? replaceAssets(cleanPageHtml(parts.copy), images) : '';
  if (!body) problems.push('Текст и структура не были написаны');
  const css = [crewBaseCss(contract)];
  if (parts.design) css.push(`/* ── Дизайн ── */\n${cleanCss(parts.design)}`);
  else problems.push('Дизайн не был написан');
  if (parts.helper) css.push(`/* ── Помощник: адаптив и доступность ── */\n${cleanCss(parts.helper)}`);
  let js = "'use strict';\n";
  if (parts.code) {
    const block = `(() => {\n  try {\n${parts.code.trim()}\n  } catch (error) {\n    console.error('[app]', error);\n  }\n})();\n`;
    if (isValidScript(block)) js += block;
    else problems.push('JS не прошёл синтаксис и не подключён');
  }
  const html = `<!doctype html>
<html lang="${contract.lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(contract.name)}</title>
  <link rel="stylesheet" href="styles.css" />
</head>
<body>
${body}
${creditsHtml(images)}
<script src="app.js"></script>
</body>
</html>
`;
  return {
    files: [makeBranchFile('index.html', html), makeBranchFile('styles.css', css.join('\n')), makeBranchFile('app.js', js)],
    problems,
  };
}
