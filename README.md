# ModelHive

**Free models, orchestrated.** Агрегатор бесплатных AI-моделей с умным роутером, стриминговым чатом и мультиагентным Code Mode: несколько моделей пишут проект параллельно в изолированных ветках, режиссёр проверяет их и отдаёт лучший результат.

![Code Mode](docs/screenshots/code-mode.png)

## Что реально работает

| Область | Статус |
|---|---|
| Бэкенд-прокси к OpenRouter / Groq / Cerebras / Google AI Studio (OpenAI-compatible) | ✅ ключи только на сервере |
| Классификатор задач (код / чат / рассуждение / длинный контекст / перевод) | ✅ эвристики, единицы миллисекунд |
| Роутер с RPM/RPD-окнами, 429/402/5xx fallback, cooldown, сохранение счётчиков | ✅ |
| Chat: SSE-стриминг токенов, markdown + подсветка, копирование, история, стоп | ✅ |
| Персональный стиль общения в system prompt и профиле | ✅ |
| Google OAuth (PKCE, state, HttpOnly cookie) | ✅ требует своих OAuth-ключей |
| Dev-вход для локальной проверки | ✅ только при `DEV_AUTH=true` и не в production |
| Code Mode: выбор 2–3 моделей, параллельные ветки, реальные статусы из токенов | ✅ |
| Парсер файловых бандлов, Monaco, автосохранение, сравнение ветвей | ✅ |
| Валидация: HTML/CSS/JSON, `node --check`, локальные ассеты, runtime-смоук сервера | ✅ |
| Независимое ревью второй моделью + один цикл доработки | ✅ |
| Превью static в sandboxed iframe с CSP | ✅ ассеты инлайнятся, `connect-src 'none'` |
| Server preview с пробросом порта | ✅ Docker, иначе process fallback |
| MCP: read-only filesystem connector и tool API | ✅ минимальный набор |
| Агент в чате: сам вызывает инструменты, стримит шаги, лимит шагов и времени | ✅ поиск, страницы, вики, время, счёт, единицы, погода, JS-песочница, заметки |
| Remote MCP (browser/GitHub/Notion) | 🧩 TODO, архитектурный реестр уже заложен |
| Docker-изоляция серверного кода | ⚠️ если Docker не установлен, используется process fallback |

> В репозитории включён **локальный demo-провайдер** (`MOCK_PROVIDER=true`), чтобы весь сценарий можно было проверить без API-ключей. Demo-модели явно помечены в UI и не выдают себя за реальные. Для настоящих ответов добавьте ключ и выставьте `MOCK_PROVIDER=false`.

## Стек и почему

- **Fastify + TypeScript** — предсказуемый HTTP-слой, SSE, строгие границы API.
- **React + Vite** — быстрый UI, Monaco Editor, React Markdown.
- **OpenAI-compatible адаптер** — один код для четырёх провайдеров; особенности провайдера остаются в конфиге.
- **JSON-хранилище** — профили, чаты, проекты и счётчики лимитов переживают рестарт без внешней БД. Для масштабирования замените `JsonStore` на Postgres.
- **Docker / Node permission model** — пользовательский код не выполняется в процессе API.

## Быстрый запуск (Windows / macOS / Linux)

Требования: **Node.js 22+** (проверено на 26), npm.

```bash
cd model-hive
npm install
copy .env.example .env        # Windows
# cp .env.example .env        # macOS/Linux
```

Сгенерируйте секрет и вставьте его в `SESSION_SECRET`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Для локального запуска без ключей оставьте:

```env
DEV_AUTH=true
MOCK_PROVIDER=true
```

Запуск:

```bash
npm run dev
```

- UI: **http://localhost:5173** (открывайте именно `localhost`, не `127.0.0.1`, иначе cookie-домен OAuth может не совпасть)
- API: **http://localhost:8787**
- Для входа нажмите **«Войти как Dev Pilot»** (кнопка есть только в dev).

Production-сборка:

```bash
npm run build
npm start
```

После сборки Fastify отдаёт фронтенд с `http://localhost:8787` (если `SERVE_WEB` не `false`). С `NODE_ENV=production` сервер **откажется стартовать**, пока конфиг небезопасен (см. «Production-деплой»).

## Production-деплой (Вариант A: Vercel + API-контейнер)

**Текущий деплой**

| | URL |
|---|---|
| Веб (Vercel) | https://model-hive.vercel.app |
| API (Render free, Frankfurt; данные в Neon Postgres) | https://model-hive-api.onrender.com (`/api/health`) |

С 5 декабря 2026 API работает на Render (см. «API на Render» ниже): у аккаунта Fly с `model-hive-api-2` закончился триал. Данные с тома Fly не перенесены.
| Репозиторий | https://github.com/frontos123456789-byte/model-hive (private) |

Проверено на живом URL: health через rewrite, SPA-fallback, `401` без сессии, dev-вход `403`, cross-origin PATCH `403`, SSE через Vercel без буферизации (`/api/health/stream`: 5 событий с интервалом ~1000 мс, как и напрямую).

```text
Браузер ──► Vercel (apps/web/dist, SPA) ──rewrite /api/*──► Fastify API (Docker, 1 инстанс, volume /data) ──► провайдеры
```

- **Почему не всё на Vercel.** Code Mode — долгие фоновые задачи с SSE и in-memory воркерами, JSON-хранилище на диске, OAuth state в памяти. Vercel Functions эфемерны и ограничены по времени; перенос потребовал бы Postgres, очередь и внешний sandbox (Вариант B). Сейчас выбран A.
- **Один origin.** Браузер ходит на `https://<vercel-url>/api/*`, Vercel проксирует на API. Cookie остаются first-party (`HttpOnly; Secure; SameSite=Lax`), CORS не нужен, CSRF закрыт проверкой `Origin` на мутирующих запросах.
- **SSE через rewrite** нужно проверить на живом URL. Если Vercel буферизует поток или рвёт длинные ответы — fallback: API на поддомене + CORS с credentials + `SameSite=None`.
- **Код моделей не выполняется в production.** `SANDBOX_MODE=off`: серверное превью и runtime-смоук node-веток выключены, в UI показывается явная причина. Статическое превью (sandboxed iframe, `connect-src 'none'`) работает. Process fallback в production запрещён.

### API-хост

`Dockerfile` собирает только сервер. Пример для Fly.io — `fly.toml` (volume `/data`, ровно одна машина). Подойдёт любой Docker-хост с постоянным диском.

```bash
fly launch --no-deploy --copy-config
fly volumes create model_hive_data --size 1
# Проще: .\scripts\set-fly-secrets.ps1 -NewSessionSecret (скрытый ввод, SESSION_SECRET генерируется сам)
fly secrets set SESSION_SECRET=<64 hex> APP_URL=https://<vercel-url> WEB_ORIGIN=https://<vercel-url> \
  GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... OPENROUTER_API_KEY=... \
  ALLOWED_EMAILS=you@gmail.com
fly deploy
# Если сборщик Depot зависает по таймауту: fly deploy --depot=false
curl https://<api-host>/api/health
```

### API на Render (бесплатно) + Neon

Бесплатный план Render не даёт постоянного диска: файлы стираются при каждом перезапуске и засыпании (через 15 минут без запросов). Поэтому при заданном `DATABASE_URL` сервер зеркалит весь `DATA_DIR` в таблицу `mh_files` в Postgres (например, бесплатный Neon): перед стартом восстанавливает файлы из базы, после записи (через ~1,5 с), раз в 15 с и при остановке сохраняет изменения. Если база задана, но недоступна, сервер не стартует, чтобы не начать с пустыми данными.

1. Neon: создайте проект и скопируйте connection string (`postgresql://…?sslmode=require`).
2. Render: New → Blueprint → этот репозиторий. `render.yaml` создаст сервис `model-hive-api` (Docker, free, Frankfurt). `SESSION_SECRET` генерируется сам. В форме вставьте `DATABASE_URL`, `ALLOWED_EMAILS`, `GOOGLE_CLIENT_ID/SECRET` и ключи провайдеров.
3. Проверьте `https://<service>.onrender.com/api/health`, затем поменяйте `destination` первого rewrite в `vercel.json`.

Первый запрос после засыпания ждёт около минуты, пока Render поднимет контейнер.

### Vercel

1. `vercel.json` уже проксирует `/api/*` на `https://model-hive-api.onrender.com`. Менять нужно, только если API живёт на другом хосте: поправьте `destination` первого rewrite.
2. Импортируйте репозиторий, Root Directory — корень репо (npm workspaces). Build/output/install уже заданы в `vercel.json`.
3. Переменные окружения на Vercel **не нужны**: фронтенд не содержит ключей.
4. Google OAuth redirect URI: `https://<vercel-url>/api/auth/google/callback`.

### Production-переменные (API)

| Переменная | Значение |
|---|---|
| `NODE_ENV` | `production` |
| `SESSION_SECRET` | ≥ 32 случайных символа; placeholder отклоняется |
| `APP_URL`, `WEB_ORIGIN` | оба = `https://<vercel-url>` (https обязателен) |
| `DEV_AUTH`, `MOCK_PROVIDER` | `false` (иначе сервер не стартует) |
| `SANDBOX_MODE` | `off` (или `docker`, если хост реально даёт Docker) |
| `HOST` / `PORT` | `0.0.0.0` / `8787` |
| `TRUST_PROXY` | `true` (по умолчанию в production) |
| `SERVE_WEB` | `false` (SPA отдаёт Vercel) |
| `DATA_DIR` | `/data` (persistent volume) |
| `GOOGLE_CLIENT_ID/SECRET` | OAuth |
| `ALLOWED_EMAILS` | **обязательно**: через запятую, кому можно входить через Google (регистр не важен). Пусто в production → вход через Google закрыт для всех |
| `RATE_LIMIT_CHAT_PER_MIN` / `RATE_LIMIT_CODE_PER_HOUR` / `RATE_LIMIT_HEALTH_PER_MIN` | необязательно; по умолчанию `20` / `10` / `30` |
| `OPENROUTER_API_KEY` и др. | хотя бы один ключ, иначе чат и Code Mode явно отвечают «Нет доступных моделей», а `/api/health` → `modelsReady:false` |

### Rollback

- Vercel: Deployments → предыдущий деплой → *Promote to Production* (или `vercel rollback`).
- API: `fly releases` → `fly deploy --image <предыдущий образ>`. Данные на volume не трогаются.
- Перед рискованным релизом: `fly ssh console -C "tar czf - /data" > backup.tgz`.

## Ключи провайдеров

Добавьте только те, что нужны. Модели без ключа автоматически не попадают в пул.

```env
OPENROUTER_API_KEY=...
GROQ_API_KEY=...
CEREBRAS_API_KEY=...
GOOGLE_AI_API_KEY=...
```

Где получить бесплатные ключи:

1. **OpenRouter** — https://openrouter.ai/keys; фильтр бесплатных моделей: https://openrouter.ai/models?max_price=0. Бесплатные модели имеют суффикс `:free`, лимиты зависят от аккаунта.
2. **Groq** — https://console.groq.com/keys; free tier с RPM/RPD-ограничениями.
3. **Cerebras** — https://cloud.cerebras.ai; free tier.
4. **Google AI Studio** — https://aistudio.google.com/apikey; Gemini free tier (квоты выдаются на проект).

После изменения `.env` перезапустите сервер. Ключи читаются только бэкендом, никогда не отправляются в браузер, не попадают в SSE-события и не передаются в песочницу.

Названия моделей и лимиты меняются у провайдеров. Пул — декларативный файл `apps/server/src/models/catalog.ts`; обновите `upstreamModel` и лимиты, не меняя код роутера. Текущие значения RPM/RPD — консервативные оценки, проверяйте актуальные условия провайдера.

## Google OAuth

1. В [Google Cloud Console](https://console.cloud.google.com/apis/credentials) создайте OAuth Client ID типа **Web application**.
2. Authorized redirect URI:
   ```text
   http://localhost:8787/api/auth/google/callback
   ```
   Для production — `https://ваш-домен/api/auth/google/callback`.
3. Заполните:
   ```env
   GOOGLE_CLIENT_ID=...
   GOOGLE_CLIENT_SECRET=...
   APP_URL=http://localhost:8787
   WEB_ORIGIN=http://localhost:5173
   DEV_AUTH=false
   ```
4. Добавьте свою почту в список разрешённых (без этого в production вход через Google закрыт для всех):
   ```env
   ALLOWED_EMAILS=you@gmail.com,friend@gmail.com
   ```
   Регистр букв не важен. Если убрать адрес из списка, его сессия перестаёт работать при следующем запросе. Локально (не production) пустой список пускает любой Google-аккаунт.
5. Откройте `/login` и войдите через Google.

Вход только через Google OAuth; SMS/пароли не реализованы. Сессия — подписанная HttpOnly cookie, SameSite=Lax. OAuth использует `state` + PKCE.

## Как устроен Code Mode

Агенты **сами** решают, что делать. Нет ролей, общего контракта и заранее расписанных шагов. Каждая ветка — отдельный агент: он может искать в интернете и открывать страницы (документация, идеи), читать и писать файлы только внутри своей папки, и остановиться, когда проект готов. Число шагов и время ограничены (`AGENT_MAX_STEPS`, `AGENT_CODE_TIME_BUDGET_MS`).

Дальше как раньше: файлы проверяются, ветки сравниваются, превью и сравнение остаются. Режимы `crew`, `team` и `arena` по-прежнему выбирают несколько моделей, но пишут они одним и тем же свободным циклом, а не по сценарию.

Старые проекты открываются. Превью static по-прежнему в sandboxed iframe.

**Режим арены:**

1. **Классификация** промпта (< 5 мс) и выбор команды из доступного пула с учётом качества под задачу, здоровья и квот.
2. Модели получают один и тот же бриф в **изолированные папки** `.data/workspaces/<project>/<branch>`.
3. Пока идёт поток токенов, UI показывает **реальные** события: активный файл/строку из парсера JSON-бандла, количество токенов, диффы файлов, ошибки/фоллбеки. Фейковых прогресс-сообщений нет.
   **Живая сборка.** С момента, когда ветка получила задачу, справа открывается превью, собранное прямо из потока токенов. Сервер декодирует частично написанные файлы JSON-бандла и шлёт клиенту только прирост текста (`branch.live`). Страница пересобирается в sandboxed iframe без перезагрузки (`allow-scripts` без `allow-same-origin`, CSP `connect-src 'none'`; JS в живом режиме не исполняется). Курсор модели ставится туда, где реально появился её вывод: в конец последнего написанного текста при записи HTML, на элемент текущего CSS-селектора или на элемент, к которому обращается пишущийся JS. Курсор плавно переходит между этими точками. Пока пишут несколько моделей, видны все ветки сразу, каждая со своим курсором. Monaco в это время показывает реальный текст файла, который пишет модель.
4. После генерации: запись файлов → статические проверки → `node --check` → для node-проектов запуск в sandbox и HTTP-смоук → ревью отдельной моделью.
5. При ошибках — один автоматический цикл доработки с конкретными ошибками. Затем ветки сравниваются по score; выбирается **цельный лучший результат**, а не склейка. Остальные ветки доступны в сравнении и Monaco.

Score: валидация 55 + ревью до 35 + бонусы за файлы/чистоту; штраф за ошибки и доработку.

### Песочницы

- **Static** — отдельный `iframe sandbox="allow-scripts"` (без `allow-same-origin`), CSP `connect-src 'none'`. Локальные CSS/JS инлайнятся в HTML, чтобы sandboxed-origin не блокировал свои же ресурсы. Выполнение не затрагивает основной документ.
- **Node** — при наличии Docker: `--network none`, read-only FS, лимиты CPU/RAM/PID, non-root, порт только на `127.0.0.1`. Без Docker: отдельный процесс с Node `--permission`, `--allow-net` + preload network guard (блокирует outbound), чистым env, лимитом heap и `taskkill` по дереву.
- Process fallback — **не** граница безопасности уровня VM. Для публичного деплоя обязательно установите Docker и образ:
  ```bash
  docker pull node:22-alpine
  ```
  При `SANDBOX_MODE=auto` Docker используется автоматически; если его нет — process fallback и предупреждение в UI.

## Структура

```text
model-hive/
├─ apps/server/src/
│  ├─ providers/        OpenAI-compatible adapters + demo provider
│  ├─ routing/          classifier, model router, quota fallback
│  ├─ chat/             chat prompts + SSE route
│  ├─ code/             director, parser, validator, workspace, sandbox
│  ├─ preview/          sandboxed static preview + port forwarding API
│  ├─ auth/             Google OAuth/PKCE, signed sessions
│  ├─ mcp/              connector registry + filesystem tools
│  ├─ repositories/     JSON persistence
│  └─ settings/         profile, models, connectors API
├─ apps/web/src/
│  ├─ pages/            Login, Chat, Code, Settings
│  ├─ components/       UI, chat, Monaco, director room, preview
│  ├─ hooks/            live project SSE
│  └─ styles/           CSS variables, themes, layout
├─ sandbox/guard.cjs    outbound network guard for process sandbox
└─ .env.example
```

## Переменные окружения

| Переменная | Назначение |
|---|---|
| `PORT`, `APP_URL`, `WEB_ORIGIN` | адрес API, OAuth callback, frontend |
| `SESSION_SECRET` | HMAC-ключ сессионных cookie; обязателен в production |
| `DATA_DIR` | каталог JSON-данных и workspace (`.data`) |
| `DEV_AUTH` | локальный вход без Google; **только dev** |
| `GOOGLE_CLIENT_ID/SECRET` | Google OAuth |
| `ALLOWED_EMAILS` | кому можно входить через Google (через запятую); пусто в production = никому |
| `RATE_LIMIT_CHAT_PER_MIN` | сообщений в чат на пользователя в минуту (по умолчанию 20) |
| `RATE_LIMIT_CODE_PER_HOUR` | новых Code Mode проектов на пользователя в час (по умолчанию 10) |
| `RATE_LIMIT_HEALTH_PER_MIN` | запросов к `/api/health` и `/api/health/stream` с одного IP в минуту (по умолчанию 30) |
| `RATE_LIMIT_TOOLS_PER_MIN` | вызовов инструментов агента на пользователя в минуту (по умолчанию 40) |
| `TAVILY_API_KEY` | необязательный поиск Tavily; если пусто, берётся Brave, затем DuckDuckGo |
| `BRAVE_SEARCH_API_KEY` | необязательный поиск Brave |
| `AGENT_MAX_STEPS` | сколько ходов модели может сделать агент (по умолчанию 25, потолок 40) |
| `AGENT_TIME_BUDGET_MS` | сколько миллисекунд длится агент в чате (по умолчанию 90000) |
| `AGENT_CODE_TIME_BUDGET_MS` | то же для одной ветки Code Mode (по умолчанию 180000) |
| `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `CEREBRAS_API_KEY`, `GOOGLE_AI_API_KEY` | провайдеры |
| `MOCK_PROVIDER` | локальные demo-модели |
| `SANDBOX_MODE` | `auto` / `docker` / `process` |
| `SANDBOX_IDLE_TIMEOUT_MS` | автостоп серверных песочниц |
| `PROVIDER_TIMEOUT_MS`, `PROVIDER_TTFT_TIMEOUT_MS` | таймауты ответа и первого токена |

## API (кратко)

- `GET /api/models` — пул, здоровье, квоты, возможности sandbox
- `GET/POST /api/chat/sessions`, `POST /api/chat/sessions/:id/messages` — SSE
- `POST /api/code/projects`, `GET /api/code/projects/:id`, `GET .../events` — SSE
- `PUT .../branches/:branchId/files` — автосохранение Monaco
- `POST .../branches/:branchId/preview/start|stop`
- `GET /api/preview/static/:project/:branch/*` — sandboxed preview
- `PATCH /api/profile` — тема и стиль
- `GET/POST/DELETE /api/mcp/connectors...` — коннекторы и tools

## Проверка

```bash
npm run typecheck
npm test
npm run build
```

`vitest` покрывает классификатор, парсер бандлов, path traversal, live-tracker активного файла, валидацию production-конфига, выключенную песочницу, а также безопасность: `401` без входа, `403` без/с чужим `Origin`, отказ почте не из `ALLOWED_EMAILS`, лимиты запросов (сервер) и фильтр ссылок в Markdown (веб). CI (`.github/workflows/ci.yml`): install → typecheck → test → build → скан бандла на ключи.

## Известные ограничения / следующие шаги

- Remote MCP transport (Streamable HTTP/stdio), browser/GitHub/Notion — **TODO**; в UI они честно помечены `planned`. Инструменты агента в чате — отдельные, не MCP.
- Вложения и понимание картинок в чате нет, поэтому отдельного инструмента для них нет.
- Код в агенте — только JavaScript внутри QuickJS (WASM): нет сети и файлов хоста. Python (Pyodide) не встроен: на машине Fly 256 МБ ему тесно. Нативных пакетов Docker для этого не нужно.
- Process sandbox — best effort, не заменяет контейнер. Docker-режим реализован, но не проверялся в этом окружении (Docker отсутствовал); process fallback проверен end-to-end.
- JSON store рассчитан на один инстанс. При горизонтальном масштабировании нужен Postgres/Redis и общий rate-limit.
- Server preview в production выключен (`SANDBOX_MODE=off`): нужна внешняя изолированная песочница (контейнер/VM-runner) и проброс превью через неё — **TODO**.
- Перезапуск API прерывает идущие генерации Code Mode (воркеры живут в памяти процесса); durable-очередь — TODO.
- **Текущий деплой на Fly.io — trial без карты:** машину останавливают каждые 5 минут и поднимают при следующем запросе. Вход, чат и история работают (данные на volume), но ответ, попавший на момент остановки, обрывается, а Code Mode (генерация дольше 5 минут) на production фактически не завершается. Снимается добавлением карты в Fly (≈$2–3/мес).
- Бесплатные наборы моделей меняются: каталог требует периодической актуализации.
- Генерация и ревью на бесплатных моделях могут быть медленными; таймауты и fallback включены.

## Безопасность

- Секреты только в `.env`; `.env` в `.gitignore`.
- Cookie HttpOnly/SameSite; проверка Origin на мутирующих API-запросах (запрос без `Origin` тоже отклоняется, `403`).
- Сессии хранятся на сервере (до 20 устройств на аккаунт): «Выйти» отзывает сессию этого устройства, и её cookie перестаёт работать даже в копии; «Выйти на всех устройствах» (`POST /api/auth/logout-all`) отзывает все.
- Статическое превью отдаётся с CSP `sandbox allow-scripts`: даже открытое напрямую во вкладке, оно работает в изолированном origin, а не от имени приложения.
- Вход через Google только для почт из `ALLOWED_EMAILS`; пустой список в production = вход закрыт.
- Лимиты запросов: чат и Code Mode на пользователя, инструменты агента на пользователя, `/api/health*` на IP (в памяти, один инстанс).
- `fetch_url` ходит только по http/https и заново проверяет адрес после каждого редиректа. Закрыты loopback, частные и link-local сети, служебные имена вроде metadata.
- `/api/health` публично отдаёт только `{ ok, modelsReady }`.
- Ссылки в ответах моделей кликабельны только для `http`, `https`, `mailto`; остальное (например `javascript:`) показывается текстом.
- Сайт нельзя встроить в чужой iframe (`frame-ancestors 'none'`, `X-Frame-Options: DENY` в `vercel.json`); production-сборка без source maps.
- Sandboxed iframe без same-origin и с `connect-src 'none'`.
- Workspace paths нормализуются и блокируют `..`, `.git`, `.env`, `node_modules`.
- Пользовательский Node-код — отдельный процесс/контейнер, не основной процесс API.

Лицензия: MIT (`LICENSE`).
