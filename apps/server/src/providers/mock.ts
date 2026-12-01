import type { ModelDefinition, ProviderStreamEvent } from '../types.js';
import type { LlmRequest, ModelProvider } from './types.js';

const mockCodeDelayMs = Math.max(0, Number.parseInt(process.env.MOCK_CODE_DELAY_MS ?? '', 10) || 9);
const mockChatDelayMs = Math.max(0, Number.parseInt(process.env.MOCK_CHAT_DELAY_MS ?? '', 10) || 13);

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(timer);
        reject(new DOMException('Aborted', 'AbortError'));
      },
      { once: true },
    );
  });

function latestUser(messages: LlmRequest['messages']): string {
  return [...messages].reverse().find((message) => message.role === 'user')?.content ?? '';
}

function titleFromPrompt(prompt: string): string {
  const clean = prompt
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return clean.slice(0, 72) || 'Untitled orbit';
}

interface DemoPalette {
  bg: string;
  panel: string;
  ink: string;
  muted: string;
  accent: string;
  accent2: string;
  name: string;
  headline: string;
  subline: string;
}

const PALETTES: Record<string, DemoPalette> = {
  'demo-atelier': {
    bg: '#080b09',
    panel: '#101710',
    ink: '#f0f7e8',
    muted: '#93a48d',
    accent: '#c8ff4d',
    accent2: '#7ef0b0',
    name: 'ATELIER',
    headline: 'A quieter kind of orbit.',
    subline: 'A tiny interactive canvas, streamed live by ModelHive’s local demo engine.',
  },
  'demo-sprinter': {
    bg: '#050b11',
    panel: '#0b1620',
    ink: '#ecf8ff',
    muted: '#84a0b2',
    accent: '#4de7ff',
    accent2: '#8a9dff',
    name: 'SPRINTER',
    headline: 'Fast ideas leave a trace.',
    subline: 'A tiny interactive canvas, streamed live by ModelHive’s local demo engine.',
  },
  'demo-critic': {
    bg: '#0b080f',
    panel: '#151020',
    ink: '#f6efff',
    muted: '#a295b8',
    accent: '#c6a6ff',
    accent2: '#ff8ac8',
    name: 'CRITIC',
    headline: 'Every branch earns its light.',
    subline: 'A tiny interactive canvas, streamed live by ModelHive’s local demo engine.',
  },
};

function buildDemoApp(prompt: string, palette: DemoPalette): { files: Array<{ path: string; content: string }>; entry: string; kind: 'static' } {
  const title = titleFromPrompt(prompt).replace(/[<>&"]/g, '');
  const html = `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${title}</title>
  <link rel="stylesheet" href="styles.css" />
</head>
<body>
  <canvas id="orbit" aria-label="Interactive particle canvas"></canvas>
  <div class="grain"></div>
  <header class="bar">
    <div class="brand"><span class="mark"></span>${palette.name}<small>demo build</small></div>
    <div class="badge">LOCAL DEMO PROVIDER</div>
  </header>
  <main class="hero">
    <p class="eyebrow">A live canvas experiment</p>
    <h1>${palette.headline}</h1>
    <p class="lede">${palette.subline}</p>
    <div class="controls">
      <button id="burst">Release a burst</button>
      <span class="hint">Move the pointer to bend the field</span>
    </div>
    <div class="score"><span id="count">0</span><small>orbits sparked</small></div>
  </main>
  <footer class="foot"><span>Brief captured: ${title}</span><span>HTML · CSS · Canvas JS</span></footer>
  <script src="app.js"></script>
</body>
</html>
`;
  const css = `:root{
  --bg:${palette.bg};--panel:${palette.panel};--ink:${palette.ink};--muted:${palette.muted};
  --accent:${palette.accent};--accent2:${palette.accent2};
}
*{box-sizing:border-box}
html,body{margin:0;min-height:100%;background:var(--bg);color:var(--ink);font-family:Inter,ui-sans-serif,system-ui,sans-serif}
body{overflow-x:hidden}
#orbit{position:fixed;inset:0;width:100%;height:100%;z-index:0}
.grain{position:fixed;inset:0;pointer-events:none;z-index:1;opacity:.16;background-image:url("data:image/svg+xml,%3Csvg viewBox='0 0 200 200' xmlns='http://www.w3.org/2000/svg'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='3' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='.45'/%3E%3C/svg%3E")}
.bar{position:relative;z-index:2;display:flex;justify-content:space-between;align-items:center;padding:24px 32px;border-bottom:1px solid color-mix(in srgb,var(--ink) 10%,transparent)}
.brand{display:flex;align-items:center;gap:10px;font-weight:800;letter-spacing:.16em;font-size:12px}
.mark{width:11px;height:11px;border-radius:3px;background:var(--accent);box-shadow:0 0 22px var(--accent)}
.brand small{font-weight:500;letter-spacing:.04em;color:var(--muted);margin-left:4px;text-transform:lowercase}
.badge{font-size:9px;letter-spacing:.14em;color:var(--accent);border:1px solid color-mix(in srgb,var(--accent) 40%,transparent);padding:7px 10px;border-radius:999px}
.hero{position:relative;z-index:2;padding:clamp(48px,10vh,120px) clamp(24px,7vw,112px);max-width:980px}
.eyebrow{font-size:11px;letter-spacing:.22em;text-transform:uppercase;color:var(--accent);margin:0 0 22px}
h1{font-size:clamp(46px,8vw,104px);line-height:.92;letter-spacing:-.055em;margin:0;max-width:900px;font-weight:650}
.lede{max-width:470px;color:var(--muted);font-size:16px;line-height:1.7;margin:28px 0 0}
.controls{display:flex;align-items:center;gap:18px;flex-wrap:wrap;margin-top:36px}
button{appearance:none;border:0;background:var(--accent);color:${palette.bg};font:inherit;font-weight:700;font-size:13px;padding:14px 20px;border-radius:8px;cursor:pointer;transition:transform .18s ease,box-shadow .18s ease}
button:hover{transform:translateY(-2px);box-shadow:0 10px 40px color-mix(in srgb,var(--accent) 35%,transparent)}
.hint{font-size:12px;color:var(--muted)}
.score{display:flex;align-items:flex-end;gap:12px;margin-top:70px}
.score span{font-size:clamp(42px,7vw,84px);line-height:.8;font-weight:700;color:var(--ink);font-variant-numeric:tabular-nums}
.score small{font-size:10px;letter-spacing:.16em;text-transform:uppercase;color:var(--muted);padding-bottom:8px}
.foot{position:fixed;z-index:2;bottom:0;left:0;right:0;display:flex;justify-content:space-between;gap:20px;padding:18px 32px;color:var(--muted);font-size:10px;letter-spacing:.08em;text-transform:uppercase;border-top:1px solid color-mix(in srgb,var(--ink) 8%,transparent);background:color-mix(in srgb,var(--bg) 74%,transparent);backdrop-filter:blur(14px)}
@media(max-width:700px){.bar{padding:18px}.hero{padding-top:64px}.foot{position:relative;flex-direction:column}.badge{display:none}}
`;
  const js = `const canvas = document.getElementById('orbit');
const ctx = canvas.getContext('2d');
const countEl = document.getElementById('count');
let W = 0, H = 0, dpr = 1;
let pointer = { x: innerWidth / 2, y: innerHeight / 2, down: false };
let count = 0;
const palette = ['${palette.accent}', '${palette.accent2}', '${palette.ink}'];
const particles = [];

function resize() {
  dpr = Math.min(devicePixelRatio || 1, 2);
  W = innerWidth; H = innerHeight;
  canvas.width = W * dpr; canvas.height = H * dpr;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
}

function makeParticle(burst = false) {
  const angle = Math.random() * Math.PI * 2;
  const speed = burst ? 0.9 + Math.random() * 3.2 : 0.12 + Math.random() * 0.45;
  return {
    x: burst ? W / 2 : Math.random() * W,
    y: burst ? H / 2 : Math.random() * H,
    vx: Math.cos(angle) * speed,
    vy: Math.sin(angle) * speed,
    r: Math.random() * 2.2 + 0.6,
    life: burst ? 1 : 0.5 + Math.random() * 0.5,
    color: palette[Math.floor(Math.random() * palette.length)]
  };
}

for (let i = 0; i < 90; i++) particles.push(makeParticle(false));

function frame() {
  ctx.fillStyle = 'rgba(5,8,10,0.17)';
  ctx.fillRect(0, 0, W, H);
  if (particles.length < 220 && Math.random() > 0.63) particles.push(makeParticle(false));
  const p = pointer;
  for (let i = particles.length - 1; i >= 0; i--) {
    const pt = particles[i];
    const dx = p.x - pt.x, dy = p.y - pt.y;
    const d2 = dx * dx + dy * dy + 800;
    const force = Math.min(34 / d2, 0.06);
    pt.vx += dx * force; pt.vy += dy * force;
    pt.vx *= 0.995; pt.vy *= 0.995;
    pt.x += pt.vx; pt.y += pt.vy;
    pt.life -= 0.0015;
    if (pt.x < -30 || pt.x > W + 30 || pt.y < -30 || pt.y > H + 30 || pt.life < 0) {
      particles.splice(i, 1); continue;
    }
    ctx.beginPath();
    ctx.globalAlpha = Math.min(1, pt.life + 0.18);
    ctx.fillStyle = pt.color;
    ctx.arc(pt.x, pt.y, pt.r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
  requestAnimationFrame(frame);
}

function burst() {
  for (let i = 0; i < 42; i++) particles.push(makeParticle(true));
  count += 42; countEl.textContent = String(count);
}

addEventListener('resize', resize);
addEventListener('pointermove', (e) => { pointer.x = e.clientX; pointer.y = e.clientY; });
addEventListener('pointerdown', (e) => { pointer.down = true; pointer.x = e.clientX; pointer.y = e.clientY; burst(); });
document.getElementById('burst').addEventListener('click', burst);
resize(); frame();
`;
  return {
    files: [
      { path: 'index.html', content: html },
      { path: 'styles.css', content: css },
      { path: 'app.js', content: js },
    ],
    entry: 'index.html',
    kind: 'static',
  };
}

function buildChatAnswer(request: LlmRequest): string {
  const prompt = latestUser(request.messages);
  const label = request.model.label;
  const short = prompt.replace(/\s+/g, ' ').slice(0, 180);
  return `### ${label} · локальный demo-поток

> ${short || 'Проверка стриминга'}

Этот ответ сгенерирован **встроенным demo-провайдером ModelHive**, чтобы можно было проверить SSE-стриминг, markdown, подсветку кода и переключение моделей без API-ключей. Он не претендует на ответ реальной языковой модели.

**Что уже работает в этом канале:**
- токены приходят инкрементально, интерфейс не ждёт весь ответ;
- при \`429/402/5xx\` роутер переключит модель и продолжит поток;
- история и персональный промпт добавляются в каждый запрос;
- блок ниже можно скопировать одной кнопкой.

\`\`\`ts
type Route = {
  task: 'code' | 'chat' | 'reasoning' | 'long_context' | 'translation';
  model: string;
  switches: number;
};

export function badge(route: Route): string {
  return route.switches > 0
    ? \`\${route.model} · fallback ×\${route.switches}\`
    : route.model;
}
\`\`\`

Подключите настоящий бесплатный ключ в \`.env\` и выключите \`MOCK_PROVIDER\`, чтобы этот же интерфейс отвечал через OpenRouter, Groq, Cerebras или Google AI Studio.`;
}

function buildReview(request: LlmRequest): string {
  const model = request.model;
  const bonus = model.id.includes('critic') ? 3 : 1;
  return JSON.stringify({
    score: 82 + bonus,
    summary: 'Демо-ревью: структура файлов корректна, интерактивность изолирована, обязательные элементы на месте.',
    bugs: [],
    suggestions: [
      'Добавьте prefers-reduced-motion для canvas-анимации.',
      'Проверьте контраст текста в светлых темах.',
    ],
  });
}

function systemText(request: LlmRequest): string {
  return request.messages.find((message) => message.role === 'system')?.content ?? '';
}

/** Demo answer for the team planner: one section per requested developer. */
function buildTeamPlan(request: LlmRequest): string {
  const count = Number(systemText(request).match(/exactly (\d+) vertical sections/)?.[1] ?? 3);
  const brief = latestUser(request.messages).replace(/<<<BRIEF|BRIEF>>>|Brief:/g, '').trim();
  const sections = [
    { id: 'hero', title: 'Первый экран', task: `Крупный заголовок и главная кнопка для: ${brief.slice(0, 80)}` },
    { id: 'features', title: 'Преимущества', task: 'Три карточки с преимуществами и иконками.' },
    { id: 'contact', title: 'Контакты', task: 'Призыв к действию, форма-заглушка и подвал.' },
  ].slice(0, Math.max(2, Math.min(3, count)));
  return JSON.stringify({
    name: titleFromPrompt(brief).slice(0, 40),
    lang: 'ru',
    font: 'sans',
    palette: { bg: '#0d1110', surface: '#151c19', text: '#eef5ee', muted: '#9fb0a6', accent: '#c8ff4d', accentText: '#0b0d0c' },
    sections,
  });
}

// MOCK_TEAM_FAIL_SECTION=<id>: the first model that writes that section never
// returns a usable answer (local test of a teammate picking up a dropped section).
const failingModelBySection = new Map<string, string>();

/** Demo answer for one team agent: only its own section of the shared page. */
function buildTeamSection(request: LlmRequest): string {
  const system = systemText(request);
  const id = system.match(/<section id="sec-([a-z0-9-]+)">/)?.[1] ?? 'part';
  if (process.env.MOCK_TEAM_FAIL_SECTION === id) {
    if (!failingModelBySection.has(id)) failingModelBySection.set(id, request.model.id);
    // Only the original owner's model fails; a teammate (another model) succeeds.
    if (failingModelBySection.get(id) === request.model.id) {
      return 'Thinking about the layout… (demo: no JSON produced)';
    }
  }
  const title = latestUser(request.messages).match(/YOUR section #sec-[a-z0-9-]+ «([^»]+)»/)?.[1] ?? 'Блок';
  const label = request.model.label;
  const sel = `#sec-${id}`;
  const cards = [1, 2, 3]
    .map(
      (index) => `    <article class="card">
      <span class="dot">${index}</span>
      <h3>${title} · пункт ${index}</h3>
      <p>Этот текст пишет ${label} прямо сейчас — блок «${title}» общей страницы.</p>
    </article>`,
    )
    .join('\n');
  const html = `  <div class="wrap">
    <p class="kicker">${title}</p>
    <h2>${title}: часть общей страницы</h2>
    <p class="lead">Каждый агент собирает свой блок одного и того же сайта.</p>
    <div class="grid">
${cards}
    </div>
    <button class="cta" type="button">Нажато: <b class="count">0</b></button>
  </div>`;
  const css = `${sel} .wrap { display: grid; gap: 18px; }
${sel} .kicker { color: var(--accent); text-transform: uppercase; letter-spacing: .12em; font-size: 12px; margin: 0; }
${sel} h2 { font-size: clamp(28px, 4vw, 48px); margin: 0; }
${sel} .lead { color: var(--muted); margin: 0; }
${sel} .grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px; }
${sel} .card { background: var(--surface); border-radius: var(--radius); padding: 18px; border: 1px solid rgba(255,255,255,.06); }
${sel} .dot { display: inline-grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; background: var(--accent); color: var(--accent-text); font-weight: 700; }
${sel} .cta { justify-self: start; padding: 12px 18px; border: 0; border-radius: 999px; background: var(--accent); color: var(--accent-text); font-weight: 700; cursor: pointer; }
`;
  const js = `const root = document.getElementById('sec-${id}');
const button = root.querySelector('.cta');
const count = root.querySelector('.count');
let clicks = 0;
button.addEventListener('click', () => { clicks += 1; count.textContent = String(clicks); });
`;
  return JSON.stringify({
    files: [
      { path: 'section.html', content: html },
      { path: 'section.css', content: css },
      { path: 'section.js', content: js },
    ],
  });
}

/* ── Crew mode demo: sandbox talk, director contract, one layer per role ── */

const DEMO_ROLE_BY_MODEL: Record<string, string> = {
  'demo-sprinter': 'Беру текст: напишу живые заголовки и понятную структуру страницы.',
  'demo-atelier': 'Я на дизайне — тёплая палитра, крупная типографика и аккуратная сетка.',
  'demo-critic': 'Возьму функционал: плавная прокрутка к контактам и счётчик заказов.',
  'demo-verifier': 'Я помощь: адаптив под телефоны, фокус для клавиатуры и подстрахую, если кто-то упадёт.',
};

function buildCrewLobby(request: LlmRequest): string {
  return DEMO_ROLE_BY_MODEL[request.model.id] ?? 'Беру помощь — подстрахую команду.';
}

function buildCrewContract(): string {
  return JSON.stringify({
    name: 'Пекарня «Тёплый хлеб»',
    lang: 'ru',
    font: 'serif',
    palette: { bg: '#f7f2ea', surface: '#ffffff', text: '#2a1f17', muted: '#7a6a5c', accent: '#b5542d', accentText: '#ffffff' },
    sections: [
      { id: 'hero', title: 'Первый экран', content: 'Заголовок, подзаголовок, кнопка, фото' },
      { id: 'menu', title: 'Меню', content: 'Три карточки выпечки' },
      { id: 'contact', title: 'Контакты', content: 'Адрес, часы, кнопка заказа' },
    ],
    classes: [
      { name: 'container', purpose: 'ширина' },
      { name: 'hero', purpose: 'первый экран' },
      { name: 'hero-title', purpose: 'заголовок' },
      { name: 'hero-text', purpose: 'подзаголовок' },
      { name: 'btn', purpose: 'кнопка' },
      { name: 'cards', purpose: 'сетка' },
      { name: 'card', purpose: 'карточка' },
      { name: 'photo', purpose: 'фото' },
      { name: 'footer', purpose: 'подвал' },
    ],
    interactions: [
      { id: 'cta', behavior: 'плавно прокручивает к #contact' },
      { id: 'order', behavior: 'увеличивает счётчик #orders' },
    ],
    images: [{ key: 'hero', query: 'bread bakery', alt: 'Свежий хлеб на прилавке' }],
  });
}

function buildCrewRole(request: LlmRequest): string {
  const system = systemText(request);
  if (system.includes('You are the COPYWRITER')) {
    const html = `<section id="hero" class="hero">
  <div class="container">
    <h1 class="hero-title">Хлеб, который пахнет утром</h1>
    <p class="hero-text">Печём каждую ночь на закваске — к восьми утра всё уже на полках.</p>
    <button id="cta" class="btn" type="button">Как нас найти</button>
    <img src="asset:hero" alt="Свежий хлеб на прилавке" class="photo" />
  </div>
</section>
<section id="menu">
  <div class="container cards">
    <article class="card"><h3>Деревенский</h3><p>Ржаная закваска, тмин, 36 часов брожения.</p></article>
    <article class="card"><h3>Круассан</h3><p>81 слой сливочного масла и тонкая хрустящая корочка.</p></article>
    <article class="card"><h3>Чиабатта</h3><p>Пористая, с оливковым маслом и морской солью.</p></article>
  </div>
</section>
<section id="contact">
  <div class="container">
    <h2>Приходите</h2>
    <p>Ул. Пекарей, 7 · каждый день с 7:00 до 20:00</p>
    <button id="order" class="btn" type="button">Отложить батон</button>
    <p>Отложено сегодня: <b id="orders">0</b></p>
  </div>
</section>
<footer class="footer"><div class="container">© Тёплый хлеб</div></footer>`;
    return JSON.stringify({ files: [{ path: 'page.html', content: html }] });
  }
  if (system.includes('You are the DESIGNER')) {
    const css = `.container { width: min(1080px, 92vw); margin: 0 auto; }
.hero { padding: 72px 0 48px; }
.hero-title { font-size: clamp(36px, 6vw, 72px); line-height: 1.05; margin: 0 0 16px; letter-spacing: -0.02em; }
.hero-text { font-size: 20px; color: var(--muted); max-width: 560px; }
.btn { background: var(--accent); color: var(--accent-text); border: 0; border-radius: 999px; padding: 14px 24px; font: inherit; font-weight: 600; cursor: pointer; }
.photo { margin-top: 32px; border-radius: var(--radius); aspect-ratio: 16 / 9; object-fit: cover; width: 100%; }
#menu { padding: 48px 0; }
.cards { display: grid; grid-template-columns: repeat(auto-fit, minmax(240px, 1fr)); gap: 18px; }
.card { background: var(--surface); border-radius: var(--radius); padding: 22px; box-shadow: 0 1px 0 rgba(0,0,0,.06); }
#contact { padding: 56px 0; background: var(--surface); }
.footer { padding: 24px 0; color: var(--muted); }
`;
    return JSON.stringify({ files: [{ path: 'styles.css', content: css }] });
  }
  if (system.includes('You are the DEVELOPER')) {
    const js = `const cta = document.getElementById('cta');
const contact = document.getElementById('contact');
if (cta && contact) cta.addEventListener('click', () => contact.scrollIntoView({ behavior: 'smooth' }));
const order = document.getElementById('order');
const orders = document.getElementById('orders');
let count = 0;
if (order && orders) order.addEventListener('click', () => { count += 1; orders.textContent = String(count); });
`;
    return JSON.stringify({ files: [{ path: 'app.js', content: js }] });
  }
  const css = `@media (max-width: 720px) {
  .hero { padding: 40px 0 28px; }
  .hero-text { font-size: 17px; }
  .cards { grid-template-columns: 1fr; }
}
.btn:focus-visible { outline: 3px solid var(--text); outline-offset: 3px; }
.btn { transition: transform .15s ease; }
.btn:hover { transform: translateY(-1px); }
@media (prefers-reduced-motion: reduce) { .btn { transition: none; } }
`;
  return JSON.stringify({ files: [{ path: 'polish.css', content: css }] });
}

function buildCodeBundle(request: LlmRequest): string {
  if (/You are the (COPYWRITER|DESIGNER|DEVELOPER|HELPER)/.test(systemText(request))) return buildCrewRole(request);
  if (systemText(request).includes('"path":"section.html"')) return buildTeamSection(request);
  const prompt = latestUser(request.messages);
  const palette = PALETTES[request.model.id] ?? PALETTES['demo-atelier']!;
  const bundle = buildDemoApp(prompt, palette);
  return JSON.stringify({
    name: titleFromPrompt(prompt),
    kind: bundle.kind,
    entry: bundle.entry,
    notes: `Demo bundle from ${request.model.label}.`,
    files: bundle.files,
  });
}

function orchestraPlan(request: LlmRequest): string {
  const system = systemText(request);
  const ids = [...system.matchAll(/model:([a-z0-9-]+)/g)].map((match) => match[1]).filter((id): id is string => Boolean(id));
  const pool = ids.length > 0 ? ids : ['demo-atelier', 'demo-sprinter', 'demo-critic'];
  const question = latestUser(request.messages);
  if (system.includes('context:code')) {
    const workers = pool.slice(0, Math.min(3, pool.length));
    return JSON.stringify({
      strategy: 'team',
      reason: 'Сборку делю сам: страница, оформление и поведение — отдельными работниками.',
      steps: workers.map((modelId, index) => ({
        id: ['page', 'look', 'motion'][index] ?? `part${index}`,
        title: ['Страница', 'Оформление', 'Поведение'][index] ?? 'Часть',
        kind: 'code',
        modelId,
        parallelGroup: 'build',
        brief: `${['Собери разметку index.html', 'Собери styles.css', 'Собери app.js'][index] ?? 'Собери файл'} для задачи:\n${question.slice(0, 500)}`,
        needsTools: false,
      })),
    });
  }
  const heavy = question.length > 80 || /сравни|разбер|архитектур|несколько|оркестр/i.test(question);
  if (!heavy) {
    return JSON.stringify({
      strategy: 'direct',
      reason: 'Вопрос короткий, хватит одной быстрой модели.',
      steps: [{ id: 'answer', title: 'Ответить', kind: 'answer', modelId: pool[0] ?? null, parallelGroup: null, brief: question.slice(0, 500), needsTools: false }],
    });
  }
  const a = pool[0] ?? null;
  const b = pool[1] ?? a;
  const c = pool[2] ?? b;
  return JSON.stringify({
    strategy: 'team',
    reason: 'Вопрос составной: факты, второй взгляд и проверка, потом общий ответ.',
    steps: [
      { id: 'facts', title: 'Собрать факты', kind: 'research', modelId: a, parallelGroup: 'look', brief: `Собери главные факты по вопросу:\n${question.slice(0, 400)}`, needsTools: true },
      { id: 'angle', title: 'Второй взгляд', kind: 'research', modelId: b, parallelGroup: 'look', brief: `Дай другой угол на тот же вопрос:\n${question.slice(0, 400)}`, needsTools: false },
      { id: 'check', title: 'Проверить', kind: 'critique', modelId: c, parallelGroup: null, brief: 'Проверь черновики.', needsTools: false },
      { id: 'join', title: 'Собрать ответ', kind: 'merge', modelId: a, parallelGroup: null, brief: 'Собери итоговый ответ.', needsTools: false },
    ],
  });
}

function wantsDemoAgent(request: LlmRequest): boolean {
  return request.purpose === 'chat' && Boolean(request.tools?.length) && /демо-агент/i.test(latestUser(request.messages));
}

export class MockProvider implements ModelProvider {
  readonly id = 'mock' as const;
  readonly label = 'Local demo';
  readonly configured = true;

  async *stream(request: LlmRequest): AsyncGenerator<ProviderStreamEvent> {
    // A local demo of the agent loop: one prompt asks for two real tools, then a normal answer.
    if (wantsDemoAgent(request)) {
      const toolTurns = request.messages.filter((message) => message.role === 'tool').length;
      if (toolTurns === 0) {
        yield { type: 'tool_delta', tool: { index: 0, id: 'demo-calc', name: 'calculator' } };
        yield { type: 'tool_delta', tool: { index: 0, arguments: JSON.stringify({ expression: '12 * 8' }) } };
        yield { type: 'usage', usage: { inputTokens: 24, outputTokens: 12 } };
        yield { type: 'finish', finishReason: 'tool_calls' };
        return;
      }
      if (toolTurns === 1) {
        yield { type: 'tool_delta', tool: { index: 0, id: 'demo-time', name: 'current_time' } };
        yield { type: 'tool_delta', tool: { index: 0, arguments: JSON.stringify({ timezone: 'Europe/Moscow' }) } };
        yield { type: 'usage', usage: { inputTokens: 40, outputTokens: 10 } };
        yield { type: 'finish', finishReason: 'tool_calls' };
        return;
      }
    }

    const system = systemText(request);
    if (system.includes('ORCHESTRA_WORKER') && system.includes('needs-tools') && request.tools?.length && !request.messages.some((message) => message.role === 'tool')) {
      yield { type: 'tool_delta', tool: { index: 0, id: 'orch-search', name: 'web_search' } };
      yield { type: 'tool_delta', tool: { index: 0, arguments: JSON.stringify({ query: 'SSE vs WebSocket' }) } };
      yield { type: 'usage', usage: { inputTokens: 30, outputTokens: 12 } };
      yield { type: 'finish', finishReason: 'tool_calls' };
      return;
    }

    const demoAnswer = `Посчитал и сверил время. Короткий пример на TypeScript:

\`\`\`ts
export function debounce<T extends (...args: never[]) => void>(fn: T, ms: number) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args: Parameters<T>) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}
\`\`\`

12 × 8 = 96. Это локальный демо-ответ: инструменты отработали по-настоящему, текст собрал встроенный движок.`;

    let text: string;
    if (system.includes('ORCHESTRA_PLAN')) {
      text = orchestraPlan(request);
    } else if (system.includes('ORCHESTRA_CRITIC')) {
      text = JSON.stringify({ ok: true, summary: 'Черновики сходятся, явных дыр нет. Можно собирать ответ.' });
    } else if (system.includes('ORCHESTRA_MERGE')) {
      text = `Коротко: для живого ответа модели лучше держать один поток событий и отдельную панель источников.

\`\`\`ts
export function answer(plan: { steps: string[] }, sources: string[]) {
  return { text: plan.steps.join('\\n'), sources };
}
\`\`\`

Это собранный ответ оркестратора. Работники смотрели задачу с разных сторон, проверка не нашла противоречия.`;
    } else if (wantsDemoAgent(request)) {
      text = demoAnswer;
    } else if (request.purpose === 'code' || request.purpose === 'repair') {
      text = buildCodeBundle(request);
    } else if (request.purpose === 'review') {
      text = systemText(request).includes('vertical sections')
        ? buildTeamPlan(request)
        : systemText(request).includes('one shared contract')
          ? buildCrewContract()
          : buildReview(request);
    } else if (systemText(request).includes('общей песочнице')) {
      text = buildCrewLobby(request);
    } else {
      text = buildChatAnswer(request);
    }

    const chunkSize = request.purpose === 'code' ? 46 : 24;
    let produced = 0;
    for (let offset = 0; offset < text.length; offset += chunkSize) {
      // MOCK_CODE_DELAY_MS slows the local demo stream down to watch live preview.
      await sleep(request.purpose === 'code' ? mockCodeDelayMs : mockChatDelayMs, request.signal);
      const content = text.slice(offset, offset + chunkSize);
      produced += content.length;
      yield { type: 'delta', content };
    }
    yield {
      type: 'usage',
      usage: {
        inputTokens: Math.ceil(request.messages.reduce((sum, message) => sum + message.content.length, 0) / 4),
        outputTokens: Math.ceil(produced / 4),
      },
    };
    yield { type: 'finish', finishReason: 'stop' };
  }
}
