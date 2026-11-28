import type { RateLimiter } from '../http/rateLimit.js';
import type { WorkspaceManager } from '../code/workspace.js';
import { makeBranchFile } from '../code/workspace.js';
import type { NoteRepository } from './notes.js';
import { evaluateMath } from './math.js';
import { extractReadableText, type SearchHit } from './html.js';
import { searchWeb } from './search.js';
import { guardedFetch, SsrfError, type DnsLookup } from './ssrf.js';
import { runSandboxedJavaScript } from './sandbox.js';
import { TOGGLEABLE_TOOLS } from './prefs.js';

export interface AgentSource {
  title: string;
  url: string;
}

export interface ToolOutcome {
  ok: boolean;
  content: string;
  summary: string;
  preview?: string;
  href?: string;
  sources: AgentSource[];
  file?: { path: string; content: string };
}

export interface ToolContext {
  userId: string;
  signal: AbortSignal;
  notes: NoteRepository;
  limiter: RateLimiter;
  fetchImpl?: typeof fetch;
  lookup?: DnsLookup;
  now?: Date;
  project?: {
    projectId: string;
    branchId: string;
    workspace: WorkspaceManager;
    files: Map<string, string>;
    touched: boolean;
  };
}

export interface ToolDefinition {
  name: string;
  /** Short Russian name for the settings screen. */
  title: string;
  /** One Russian sentence for the settings screen. */
  ui: string;
  description: string;
  parameters: Record<string, unknown>;
  scopes: Array<'chat' | 'code'>;
  /** Code Mode file tools stay available even when the person turns other tools off. */
  alwaysOn?: boolean;
  execute(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolOutcome>;
}

const objectSchema = (properties: Record<string, unknown>, required: string[]): Record<string, unknown> => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function fail(summary: string, content: string, href?: string): ToolOutcome {
  return { ok: false, content, summary, href, sources: [] };
}

function clip(value: string, max = 280): string {
  const line = value.replace(/\s+/g, ' ').trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
}

const UNITS: Record<string, { dim: string; toBase: (n: number) => number; fromBase: (n: number) => number }> = {
  m: { dim: 'length', toBase: (n) => n, fromBase: (n) => n },
  km: { dim: 'length', toBase: (n) => n * 1000, fromBase: (n) => n / 1000 },
  cm: { dim: 'length', toBase: (n) => n / 100, fromBase: (n) => n * 100 },
  mm: { dim: 'length', toBase: (n) => n / 1000, fromBase: (n) => n * 1000 },
  mi: { dim: 'length', toBase: (n) => n * 1609.344, fromBase: (n) => n / 1609.344 },
  ft: { dim: 'length', toBase: (n) => n * 0.3048, fromBase: (n) => n / 0.3048 },
  in: { dim: 'length', toBase: (n) => n * 0.0254, fromBase: (n) => n / 0.0254 },
  kg: { dim: 'mass', toBase: (n) => n, fromBase: (n) => n },
  g: { dim: 'mass', toBase: (n) => n / 1000, fromBase: (n) => n * 1000 },
  lb: { dim: 'mass', toBase: (n) => n * 0.45359237, fromBase: (n) => n / 0.45359237 },
  oz: { dim: 'mass', toBase: (n) => n * 0.028349523125, fromBase: (n) => n / 0.028349523125 },
  c: { dim: 'temp', toBase: (n) => n, fromBase: (n) => n },
  f: { dim: 'temp', toBase: (n) => ((n - 32) * 5) / 9, fromBase: (n) => (n * 9) / 5 + 32 },
  k: { dim: 'temp', toBase: (n) => n - 273.15, fromBase: (n) => n + 273.15 },
};

const UNIT_ALIASES: Record<string, string> = {
  meter: 'm',
  meters: 'm',
  metre: 'm',
  kilometre: 'km',
  kilometer: 'km',
  mile: 'mi',
  miles: 'mi',
  foot: 'ft',
  feet: 'ft',
  inch: 'in',
  inches: 'in',
  kilogram: 'kg',
  gram: 'g',
  pound: 'lb',
  ounce: 'oz',
  celsius: 'c',
  fahrenheit: 'f',
  kelvin: 'k',
};

function unitKey(input: string): string {
  const raw = input.trim().toLowerCase().replace(/°/g, '');
  return UNIT_ALIASES[raw] ?? raw;
}

export function convertUnits(value: number, fromRaw: string, toRaw: string): string {
  if (!Number.isFinite(value)) throw new Error('Нужно число');
  const from = UNITS[unitKey(fromRaw)];
  const to = UNITS[unitKey(toRaw)];
  if (!from || !to) throw new Error('Неизвестная единица. Длина: m km cm mm mi ft in. Масса: kg g lb oz. Температура: c f k.');
  if (from.dim !== to.dim) throw new Error('Единицы разной величины');
  const result = to.fromBase(from.toBase(value));
  if (!Number.isFinite(result)) throw new Error('Результат не является конечным числом');
  const rounded = Math.round(result * 1e6) / 1e6;
  return `${value} ${unitKey(fromRaw)} = ${rounded} ${unitKey(toRaw)}`;
}

function formatHits(hits: SearchHit[]): string {
  return hits.map((hit, index) => `${index + 1}. ${hit.title}\n${hit.url}\n${hit.snippet}`).join('\n\n');
}

async function readProjectFile(ctx: ToolContext, path: string): Promise<string | null> {
  const project = ctx.project;
  if (!project) return null;
  if (project.files.has(path)) return project.files.get(path) ?? '';
  try {
    return await project.workspace.readFile(project.projectId, project.branchId, path);
  } catch {
    return null;
  }
}

export const TOOLS: ToolDefinition[] = [
  {
    name: 'web_search',
    title: 'Поиск в интернете',
    ui: 'Искать страницы через Tavily, Brave или DuckDuckGo.',
    description:
      'Ищет в интернете и возвращает несколько ссылок с короткими выдержками. Вызывай, когда нужны свежие факты, документация или чужие формулировки нельзя выдумывать.',
    parameters: objectSchema({ query: { type: 'string', description: 'Поисковый запрос' } }, ['query']),
    scopes: ['chat', 'code'],
    async execute(args, ctx) {
      const query = text(args.query, 200);
      const summary = `ищет в интернете: ${query || '…'}`;
      if (query.length < 2) return fail(summary, 'Слишком короткий запрос');
      try {
        const found = await searchWeb(query, { signal: ctx.signal, fetchImpl: ctx.fetchImpl, lookup: ctx.lookup });
        const sources = found.hits.map((hit) => ({ title: hit.title, url: hit.url }));
        return {
          ok: true,
          summary,
          content: `Источник поиска: ${found.provider}\n\n${formatHits(found.hits)}`.slice(0, 8_000),
          preview: clip(found.hits.map((hit) => hit.title).join(' · ')),
          sources,
        };
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        return fail(summary, error instanceof Error ? error.message : 'Поиск не удался');
      }
    },
  },
  {
    name: 'fetch_url',
    title: 'Чтение страницы',
    ui: 'Открыть http(s)-страницу и забрать текст. Внутренние адреса закрыты.',
    description:
      'Скачивает одну http или https страницу и возвращает читаемый текст. Не открывает внутренние, локальные и служебные адреса.',
    parameters: objectSchema({ url: { type: 'string', description: 'Полный http(s) адрес' } }, ['url']),
    scopes: ['chat', 'code'],
    async execute(args, ctx) {
      const url = text(args.url, 2_000);
      const summary = 'читает страницу';
      if (!url) return fail(summary, 'Нет адреса');
      try {
        const response = await guardedFetch(url, {
          signal: ctx.signal,
          fetchImpl: ctx.fetchImpl,
          lookup: ctx.lookup,
          timeoutMs: 12_000,
          maxBytes: 800_000,
        });
        if (response.status >= 400) return fail(summary, `Страница ответила ${response.status}`, response.url);
        const type = response.contentType.toLowerCase();
        const textual = /text\/|json|xml|javascript|html/.test(type) || type === '';
        if (!textual) return fail(summary, 'Это не текстовая страница', response.url);
        const readable = /html|xml/.test(type) || /<html|<body|<article/i.test(response.body.slice(0, 500))
          ? extractReadableText(response.body)
          : { title: '', text: response.body.slice(0, 12_000) };
        const body = [readable.title && `Заголовок: ${readable.title}`, readable.text].filter(Boolean).join('\n\n');
        return {
          ok: true,
          summary,
          href: response.url,
          content: body.slice(0, 12_000) || 'Страница без текста',
          preview: clip(readable.title || readable.text),
          sources: [{ title: readable.title || response.url, url: response.url }],
        };
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        const message = error instanceof SsrfError ? error.message : error instanceof Error ? error.message : 'Не удалось открыть страницу';
        return fail(summary, message, url.startsWith('http') ? url : undefined);
      }
    },
  },
  {
    name: 'wikipedia',
    title: 'Википедия',
    ui: 'Короткая статья из русской или английской Википедии.',
    description: 'Ищет статью в Википедии (ru или en) и возвращает текст. Полезно для определений и справочных фактов.',
    parameters: objectSchema(
      {
        query: { type: 'string', description: 'О чём статья' },
        lang: { type: 'string', enum: ['ru', 'en'], description: 'Язык, по умолчанию ru' },
      },
      ['query'],
    ),
    scopes: ['chat', 'code'],
    async execute(args, ctx) {
      const query = text(args.query, 160);
      const lang = args.lang === 'en' ? 'en' : 'ru';
      const summary = `смотрит Википедию: ${query || '…'}`;
      if (query.length < 2) return fail(summary, 'Слишком короткий запрос');
      const endpoint = `https://${lang}.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(query)}&gsrlimit=1&prop=extracts&explaintext=1&exchars=4000&format=json&redirects=1`;
      try {
        const response = await guardedFetch(endpoint, {
          signal: ctx.signal,
          fetchImpl: ctx.fetchImpl,
          lookup: ctx.lookup,
          timeoutMs: 10_000,
          headers: { accept: 'application/json' },
        });
        const parsed = JSON.parse(response.body) as { query?: { pages?: Record<string, { title?: string; extract?: string }> } };
        const page = Object.values(parsed.query?.pages ?? {})[0];
        if (!page?.extract) return fail(summary, 'Статья не найдена');
        const url = `https://${lang}.wikipedia.org/wiki/${encodeURIComponent((page.title ?? query).replace(/ /g, '_'))}`;
        return {
          ok: true,
          summary,
          href: url,
          content: `${page.title ?? query}\n${url}\n\n${page.extract}`.slice(0, 8_000),
          preview: clip(page.extract),
          sources: [{ title: page.title ?? 'Википедия', url }],
        };
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        return fail(summary, error instanceof Error ? error.message : 'Википедия недоступна');
      }
    },
  },
  {
    name: 'current_time',
    title: 'Дата и время',
    ui: 'Текущие дата и время в нужном часовом поясе.',
    description: 'Возвращает текущие дату и время. timezone — имя IANA, например Europe/Moscow. Без аргумента — UTC.',
    parameters: objectSchema({ timezone: { type: 'string', description: 'Часовой пояс IANA' } }, []),
    scopes: ['chat', 'code'],
    async execute(args, ctx) {
      const zone = text(args.timezone, 80) || 'UTC';
      const summary = 'смотрит время';
      try {
        const formatted = new Intl.DateTimeFormat('ru-RU', { timeZone: zone, dateStyle: 'full', timeStyle: 'long' }).format(ctx.now ?? new Date());
        return { ok: true, summary, content: `${formatted} (${zone})`, preview: formatted, sources: [] };
      } catch {
        return fail(summary, 'Неизвестная временная зона. Пример: Europe/Moscow');
      }
    },
  },
  {
    name: 'calculator',
    title: 'Калькулятор',
    ui: 'Посчитать выражение без eval.',
    description:
      'Считает арифметическое выражение. Операции + - * / ^ и скобки, функции sqrt abs sin cos tan ln log round floor ceil min max, константы pi e tau. Без переменных и без eval.',
    parameters: objectSchema({ expression: { type: 'string', description: 'Выражение, например (2+2)*3' } }, ['expression']),
    scopes: ['chat', 'code'],
    async execute(args) {
      const expression = text(args.expression, 300);
      const summary = `считает: ${expression || '…'}`;
      try {
        const value = evaluateMath(expression);
        const printed = Number.isInteger(value) ? String(value) : String(Math.round(value * 1e10) / 1e10);
        return { ok: true, summary, content: `${expression} = ${printed}`, preview: printed, sources: [] };
      } catch (error) {
        return fail(summary, error instanceof Error ? error.message : 'Не удалось посчитать');
      }
    },
  },
  {
    name: 'convert',
    title: 'Единицы и валюта',
    ui: 'Перевести единицы или валюту (Frankfurter).',
    description:
      'Переводит единицы длины, массы и температуры локально, либо валюту через Frankfurter. kind: unit или currency. from и to: m, km, kg, c, f или код валюты USD, EUR.',
    parameters: objectSchema(
      {
        kind: { type: 'string', enum: ['unit', 'currency'] },
        value: { type: 'number' },
        from: { type: 'string' },
        to: { type: 'string' },
      },
      ['kind', 'value', 'from', 'to'],
    ),
    scopes: ['chat', 'code'],
    async execute(args, ctx) {
      const kind = args.kind === 'currency' ? 'currency' : args.kind === 'unit' ? 'unit' : '';
      const value = typeof args.value === 'number' ? args.value : Number(args.value);
      const from = text(args.from, 12);
      const to = text(args.to, 12);
      const summary = kind === 'currency' ? 'переводит валюту' : 'переводит единицы';
      if (!kind || !from || !to || !Number.isFinite(value)) return fail(summary, 'Нужны kind, value, from и to');
      try {
        if (kind === 'unit') {
          const content = convertUnits(value, from, to);
          return { ok: true, summary, content, preview: content, sources: [] };
        }
        if (!/^[A-Za-z]{3}$/.test(from) || !/^[A-Za-z]{3}$/.test(to)) return fail(summary, 'Код валюты — три буквы, например USD');
        if (Math.abs(value) > 1e12) return fail(summary, 'Слишком большая сумма');
        const endpoint = `https://api.frankfurter.app/latest?amount=${encodeURIComponent(String(value))}&from=${from.toUpperCase()}&to=${to.toUpperCase()}`;
        const response = await guardedFetch(endpoint, {
          signal: ctx.signal,
          fetchImpl: ctx.fetchImpl,
          lookup: ctx.lookup,
          timeoutMs: 10_000,
          headers: { accept: 'application/json' },
        });
        if (response.status >= 400) return fail(summary, `Курс не получен (${response.status})`);
        const parsed = JSON.parse(response.body) as { rates?: Record<string, number>; date?: string };
        const rate = parsed.rates?.[to.toUpperCase()];
        if (typeof rate !== 'number') return fail(summary, 'Такой пары валют нет');
        const content = `${value} ${from.toUpperCase()} = ${rate} ${to.toUpperCase()} (Frankfurter, ${parsed.date ?? 'сегодня'})`;
        return {
          ok: true,
          summary,
          content,
          preview: content,
          sources: [{ title: 'Frankfurter', url: 'https://www.frankfurter.app' }],
        };
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        return fail(summary, error instanceof Error ? error.message : 'Не удалось перевести');
      }
    },
  },
  {
    name: 'weather',
    title: 'Погода',
    ui: 'Погода сейчас через Open-Meteo, без ключа.',
    description: 'Погода в городе прямо сейчас. Данные Open-Meteo, ключ не нужен. place — название города.',
    parameters: objectSchema({ place: { type: 'string', description: 'Город' } }, ['place']),
    scopes: ['chat', 'code'],
    async execute(args, ctx) {
      const place = text(args.place, 80);
      const summary = `смотрит погоду: ${place || '…'}`;
      if (place.length < 2) return fail(summary, 'Назови город');
      try {
        const geoUrl = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(place)}&count=1&language=ru&format=json`;
        const geo = await guardedFetch(geoUrl, { signal: ctx.signal, fetchImpl: ctx.fetchImpl, lookup: ctx.lookup, timeoutMs: 10_000 });
        const geoParsed = JSON.parse(geo.body) as { results?: Array<{ name?: string; country?: string; latitude?: number; longitude?: number }> };
        const city = geoParsed.results?.[0];
        if (!city || typeof city.latitude !== 'number' || typeof city.longitude !== 'number') return fail(summary, 'Город не найден');
        const forecastUrl = `https://api.open-meteo.com/v1/forecast?latitude=${city.latitude}&longitude=${city.longitude}&current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&timezone=auto`;
        const forecast = await guardedFetch(forecastUrl, { signal: ctx.signal, fetchImpl: ctx.fetchImpl, lookup: ctx.lookup, timeoutMs: 10_000 });
        const data = JSON.parse(forecast.body) as { current?: { temperature_2m?: number; relative_humidity_2m?: number; wind_speed_10m?: number; weather_code?: number } };
        const current = data.current;
        if (!current) return fail(summary, 'Прогноз пустой');
        const where = [city.name, city.country].filter(Boolean).join(', ');
        const content = `${where}: ${current.temperature_2m ?? '—'}°C, влажность ${current.relative_humidity_2m ?? '—'}%, ветер ${current.wind_speed_10m ?? '—'} км/ч, код погоды ${current.weather_code ?? '—'}`;
        return { ok: true, summary, content, preview: content, sources: [{ title: 'Open-Meteo', url: 'https://open-meteo.com' }] };
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        return fail(summary, error instanceof Error ? error.message : 'Погода недоступна');
      }
    },
  },
  {
    name: 'run_code',
    title: 'Код',
    ui: 'Запустить JavaScript в изолированной песочнице без сети и файлов. Python на этой машине не запускается.',
    description:
      'Запускает JavaScript в изолированной песочнице QuickJS: нет сети, нет файлов, нет доступа к серверу. Python недоступен. Верни последнее значение или печатай через console.log. Лимит около 1.5 секунд.',
    parameters: objectSchema(
      {
        code: { type: 'string', description: 'Исходный код JavaScript' },
        language: { type: 'string', enum: ['javascript'], description: 'Только javascript' },
      },
      ['code'],
    ),
    scopes: ['chat', 'code'],
    async execute(args, ctx) {
      const summary = 'запускает код';
      const language = text(args.language, 20);
      if (language && language !== 'javascript' && language !== 'js') {
        return fail(summary, 'Сейчас выполняется только JavaScript. Python на сервере 256 МБ не запускается.');
      }
      const code = typeof args.code === 'string' ? args.code.slice(0, 20_000) : '';
      try {
        const result = await runSandboxedJavaScript(code, { signal: ctx.signal });
        return {
          ok: result.ok,
          summary,
          content: result.output,
          preview: clip(result.output),
          sources: [],
        };
      } catch (error) {
        if (ctx.signal.aborted) throw error;
        return fail(summary, error instanceof Error ? error.message : 'Код не выполнился');
      }
    },
  },
  {
    name: 'save_note',
    title: 'Заметка',
    ui: 'Запомнить короткую заметку для следующих чатов этого пользователя.',
    description: 'Сохраняет короткую заметку этому пользователю. Она доступна в других чатах через search_notes.',
    parameters: objectSchema({ text: { type: 'string', description: 'Текст заметки' } }, ['text']),
    scopes: ['chat', 'code'],
    async execute(args, ctx) {
      const summary = 'запоминает заметку';
      const note = text(args.text, 2_000);
      if (note.length < 2) return fail(summary, 'Слишком короткая заметка');
      try {
        const saved = await ctx.notes.save(ctx.userId, note);
        return { ok: true, summary, content: `Заметка сохранена (${saved.id.slice(0, 8)}): ${saved.text}`, preview: clip(saved.text), sources: [] };
      } catch (error) {
        return fail(summary, error instanceof Error ? error.message : 'Не удалось сохранить');
      }
    },
  },
  {
    name: 'search_notes',
    title: 'Поиск заметок',
    ui: 'Найти свои заметки из прошлых разговоров.',
    description: 'Ищет в заметках этого пользователя. Пустой query возвращает последние.',
    parameters: objectSchema({ query: { type: 'string', description: 'Что искать, можно пустым' } }, []),
    scopes: ['chat', 'code'],
    async execute(args, ctx) {
      const query = text(args.query, 200);
      const summary = query ? `ищет в заметках: ${query}` : 'ищет в заметках';
      const notes = await ctx.notes.search(ctx.userId, query);
      if (notes.length === 0) return { ok: true, summary, content: 'Заметок не нашлось', preview: 'пусто', sources: [] };
      const content = notes.map((note) => `- ${note.createdAt.slice(0, 10)}: ${note.text}`).join('\n');
      return { ok: true, summary, content, preview: clip(notes[0]?.text ?? ''), sources: [] };
    },
  },
  {
    name: 'list_files',
    title: 'Файлы проекта',
    ui: 'Список файлов текущей ветки.',
    description: 'Список файлов проекта, которые агент уже записал в эту ветку.',
    parameters: objectSchema({}, []),
    scopes: ['code'],
    alwaysOn: true,
    async execute(_args, ctx) {
      const summary = 'смотрит файлы проекта';
      const project = ctx.project;
      if (!project) return fail(summary, 'Файлы доступны только в проекте');
      const names = [...project.files.keys()].sort();
      return { ok: true, summary, content: names.length ? names.join('\n') : 'Файлов пока нет', preview: names.slice(0, 6).join(', '), sources: [] };
    },
  },
  {
    name: 'read_file',
    title: 'Чтение файла',
    ui: 'Прочитать файл проекта.',
    description: 'Читает текстовый файл проекта по относительному пути.',
    parameters: objectSchema({ path: { type: 'string', description: 'Относительный путь' } }, ['path']),
    scopes: ['code'],
    alwaysOn: true,
    async execute(args, ctx) {
      const path = text(args.path, 180);
      const summary = `читает файл ${path || '…'}`;
      if (!ctx.project) return fail(summary, 'Файлы доступны только в проекте');
      if (!path) return fail(summary, 'Нет пути');
      try {
        const content = await readProjectFile(ctx, path);
        if (content === null) return fail(summary, 'Файл не найден');
        return { ok: true, summary, content: content.slice(0, 20_000), preview: path, sources: [] };
      } catch (error) {
        return fail(summary, error instanceof Error ? error.message : 'Не удалось прочитать');
      }
    },
  },
  {
    name: 'write_file',
    title: 'Запись файла',
    ui: 'Записать файл внутрь проекта.',
    description: 'Записывает текстовый файл в проект. Путь относительный, без .. и без служебных папок.',
    parameters: objectSchema(
      {
        path: { type: 'string', description: 'Относительный путь, например index.html' },
        content: { type: 'string', description: 'Полное содержимое файла' },
      },
      ['path', 'content'],
    ),
    scopes: ['code'],
    alwaysOn: true,
    async execute(args, ctx) {
      const path = text(args.path, 180);
      const content = typeof args.content === 'string' ? args.content : '';
      const summary = `пишет файл ${path || '…'}`;
      const project = ctx.project;
      if (!project) return fail(summary, 'Файлы доступны только в проекте');
      if (!path) return fail(summary, 'Нет пути');
      if (content.length > 200_000) return fail(summary, 'Файл слишком большой');
      try {
        const file = makeBranchFile(path, content);
        await project.workspace.writeFile(project.projectId, project.branchId, file.path, file.content);
        project.files.set(file.path, file.content);
        project.touched = true;
        return { ok: true, summary, content: `Записан ${file.path}, ${file.content.length} символов`, preview: file.path, sources: [], file: { path: file.path, content: file.content } };
      } catch (error) {
        return fail(summary, error instanceof Error ? error.message : 'Не удалось записать');
      }
    },
  },
];

const byName = new Map(TOOLS.map((tool) => [tool.name, tool]));

export function toolCatalog(): Array<{ name: string; title: string; ui: string }> {
  return TOGGLEABLE_TOOLS.map((name) => {
    const tool = byName.get(name);
    return { name, title: tool?.title ?? name, ui: tool?.ui ?? '' };
  });
}

export function toolsFor(scope: 'chat' | 'code', enabled: Record<string, boolean>): ToolDefinition[] {
  return TOOLS.filter((tool) => {
    if (!tool.scopes.includes(scope)) return false;
    if (tool.alwaysOn) return true;
    return enabled[tool.name] !== false;
  });
}

export function openAiTools(tools: ToolDefinition[]): Array<{ type: 'function'; function: { name: string; description: string; parameters: Record<string, unknown> } }> {
  return tools.map((tool) => ({
    type: 'function' as const,
    function: { name: tool.name, description: tool.description, parameters: tool.parameters },
  }));
}

export function describeToolCall(name: string, args: Record<string, unknown>): { summary: string; href?: string } {
  if (name === 'web_search') return { summary: `ищет в интернете: ${text(args.query, 160) || '…'}` };
  if (name === 'fetch_url') {
    const url = text(args.url, 500);
    return { summary: 'читает страницу', href: url.startsWith('http://') || url.startsWith('https://') ? url : undefined };
  }
  if (name === 'run_code') return { summary: 'запускает код' };
  if (name === 'wikipedia') return { summary: `смотрит Википедию: ${text(args.query, 120) || '…'}` };
  if (name === 'current_time') return { summary: 'смотрит время' };
  if (name === 'calculator') return { summary: `считает: ${text(args.expression, 120) || '…'}` };
  if (name === 'convert') return { summary: args.kind === 'currency' ? 'переводит валюту' : 'переводит единицы' };
  if (name === 'weather') return { summary: `смотрит погоду: ${text(args.place, 80) || '…'}` };
  if (name === 'save_note') return { summary: 'запоминает заметку' };
  if (name === 'search_notes') return { summary: 'ищет в заметках' };
  if (name === 'write_file') return { summary: `пишет файл ${text(args.path, 80) || '…'}` };
  if (name === 'read_file') return { summary: `читает файл ${text(args.path, 80) || '…'}` };
  if (name === 'list_files') return { summary: 'смотрит файлы проекта' };
  return { summary: `вызывает ${name}` };
}

export async function executeTool(name: string, args: Record<string, unknown>, allowed: ToolDefinition[], ctx: ToolContext): Promise<ToolOutcome> {
  const tool = allowed.find((entry) => entry.name === name);
  const described = describeToolCall(name, args);
  if (!tool) return fail(described.summary, 'Этот инструмент выключен или неизвестен', described.href);
  if (!ctx.limiter.hit(`tools:${ctx.userId}`).allowed) {
    return fail(described.summary, 'Лимит инструментов на эту минуту исчерпан. Ответь без новых вызовов.', described.href);
  }
  return tool.execute(args, ctx);
}
