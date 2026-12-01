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
| Remote MCP (browser/GitHub/Notion), tool-loop в чат | 🧩 TODO, архитектурный реестр уже заложен |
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
| API (Fly.io, fra) | https://model-hive-api.fly.dev (`/api/health`) |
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
fly secrets set SESSION_SECRET=<64 hex> APP_URL=https://<vercel-url> WEB_ORIGIN=https://<vercel-url> \
  GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... OPENROUTER_API_KEY=... \
  ALLOWED_EMAILS=you@gmail.com
fly deploy
curl https://<api-host>/api/health
```

### Vercel

1. `vercel.json` уже проксирует `/api/*` на `https://model-hive-api.fly.dev`. Менять нужно, только если API живёт на другом хосте: поправьте `destination` первого rewrite.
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

**Режим экипажа (по умолчанию, `mode: "crew"`).** До 4 агентов строят **один** сайт, разделив **роли**, а не куски страницы:

1. **Песочница.** Агенты заходят по одному и по очереди говорят своими словами (это настоящие ответы моделей), какую роль берут — *текст*, *дизайн*, *функционал* или *помощь* — и одну идею. Директор распределяет роли: что агент попросил, кто первым попросил, тот и получил; оставшиеся роли раздаются по порядку.
2. **Контракт.** Директор пишет общий контракт: секции, классы, интерактивные id, палитру и шрифт, а также запросы на фото. Фото ищутся в **Wikimedia Commons**: только свободные лицензии, сервер обращается только к `*.wikimedia.org`, размер ограничен. Подпись с автором и лицензией добавляется на страницу.
3. **Холст.** Все работают над одной страницей одновременно: копирайтер пишет `page.html`, дизайнер — `styles.css`, разработчик — `app.js`, помощник — `polish.css` (адаптив, фокус, reduced-motion). Курсор каждого стоит там, где он реально работает: в конце текста, на элементе CSS-селектора или на элементе из JS. Если чья-то роль упала, её подхватывает агент, который уже закончил свою.
4. **Сборка.** Слои склеиваются в `index.html`, `styles.css` и `app.js`, затем валидация и ревью.

**Чего агенты не делают:** не смотрят видео (все модели в пуле текстовые) и не копируют чужие тексты с сайтов (авторское право): тексты пишут сами. Из интернета они берут только фото со свободной лицензией и обязательной подписью.

Режимы `team` (секции) и `arena` (конкурирующие ветки) остаются доступны через API.

**Режим команды (`mode: "team"`).** Модели строят **один** сайт вместе:

1. Общая рабочая зона открывается пустой; агенты подключаются по одному — в зоне появляются их курсоры.
2. Режиссёр (модель-планировщик, при сбое — детерминированный план) делит страницу на блоки по числу агентов и задаёт общие токены дизайна (палитра, шрифт → CSS-переменные).
3. Все агенты одновременно стримят **свой** блок одной страницы (`section.html` / `section.css` со scope `#sec-<id>` / `section.js`). Зона показывает одну страницу, собираемую из всех потоков, и курсор каждого агента внутри его блока.
4. Блоки склеиваются в `index.html` + `styles.css` + `app.js` (JS каждого блока изолирован в IIFE с try/catch и проверяется компиляцией; блок с синтаксической ошибкой не подключается и попадает в предупреждения), затем валидация и ревью. Итог — ветка «Команда».

Старые проекты в режиме арены (ветки соревнуются) продолжают открываться; API принимает `mode: "arena"`.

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

- Remote MCP transport (Streamable HTTP/stdio), browser/GitHub/Notion и подключение MCP-tools к tool-loop моделей — **TODO**; в UI они честно помечены `planned`.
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
- Лимиты запросов: чат и Code Mode на пользователя, `/api/health*` на IP (в памяти, один инстанс).
- `/api/health` публично отдаёт только `{ ok, modelsReady }`.
- Ссылки в ответах моделей кликабельны только для `http`, `https`, `mailto`; остальное (например `javascript:`) показывается текстом.
- Сайт нельзя встроить в чужой iframe (`frame-ancestors 'none'`, `X-Frame-Options: DENY` в `vercel.json`); production-сборка без source maps.
- Sandboxed iframe без same-origin и с `connect-src 'none'`.
- Workspace paths нормализуются и блокируют `..`, `.git`, `.env`, `node_modules`.
- Пользовательский Node-код — отдельный процесс/контейнер, не основной процесс API.

Лицензия: MIT (`LICENSE`).
