import { useEffect, useMemo, useState } from 'react';
import '@fontsource-variable/jetbrains-mono';
import { useNavigate } from 'react-router-dom';
import {
  AlertTriangle,
  Check,
  ChevronRight,
  CircleUserRound,
  Clock3,
  Cpu,
  FolderOpen,
  Github,
  Globe2,
  HardDrive,
  Loader2,
  LogOut,
  Moon,
  NotebookText,
  PlugZap,
  Save,
  ShieldCheck,
  Sparkles,
  Sun,
  Terminal,
  Trash2,
  Wrench,
  Zap,
} from 'lucide-react';
import { api, post } from '../lib/api';
import type { AgentPreferences, Connector, ConnectorsResponse, ModelsResponse, Persona, UserProfile } from '../types';
import { useApp } from '../state/AppContext';
import type { Connector as ConnectorType } from '../types';

const STYLE_PRESETS = [
  {
    name: 'Инженер',
    prompt: 'Отвечай кратко и по делу. Сначала вывод, потом обоснование. Используй примеры кода, где уместно. Избегай воды и общих фраз.',
  },
  {
    name: 'Наставник',
    prompt: 'Объясняй дружелюбно и пошагово, как опытный наставник. Проверяй понимание, предлагай следующий шаг и предупреждай о типичных ошибках.',
  },
  {
    name: 'Редактор',
    prompt: 'Пиши плотно и литературно. Убирай канцелярит, повторы и клише. Предпочитай короткие предложения и конкретные глаголы.',
  },
  {
    name: 'Скептик',
    prompt: 'Проверяй утверждения, отмечай неопределённость и альтернативы. Не соглашайся из вежливости; показывай, где данных не хватает.',
  },
];

const CONNECTOR_ICONS = {
  filesystem: FolderOpen,
  browser: Globe2,
  github: Github,
  notion: NotebookText,
};

export function SettingsPage() {
  const { user, setUser, theme, setTheme, logout, authConfig, toast } = useApp();
  const navigate = useNavigate();
  const [modelsData, setModelsData] = useState<ModelsResponse | null>(null);
  const [connectors, setConnectors] = useState<Connector[]>([]);
  const [connectorsNote, setConnectorsNote] = useState('');
  const [stylePrompt, setStylePrompt] = useState(user?.stylePrompt ?? '');
  const [savingPrompt, setSavingPrompt] = useState(false);
  const [promptSaved, setPromptSaved] = useState(false);
  const [testingTool, setTestingTool] = useState(false);
  const [toolResult, setToolResult] = useState<string | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [personaName, setPersonaName] = useState('');
  const [personaPrompt, setPersonaPrompt] = useState('');
  const [editingPersona, setEditingPersona] = useState<string | null>(null);
  const [agentTools, setAgentTools] = useState<Array<{ name: string; title: string; ui: string }>>([]);
  const [agentPrefs, setAgentPrefs] = useState<AgentPreferences>({ tools: {}, maxSteps: 25 });
  const [savingAgent, setSavingAgent] = useState(false);

  useEffect(() => {
    api<ModelsResponse>('/api/models').then(setModelsData).catch((loadError) => toast(loadError.message, 'error'));
    api<{ tools: Array<{ name: string; title: string; ui: string }>; agent: AgentPreferences }>('/api/agent/tools')
      .then((result) => {
        setAgentTools(result.tools);
        setAgentPrefs(result.agent);
      })
      .catch(() => undefined);
    api<ConnectorsResponse>('/api/mcp/connectors')
      .then((result) => {
        setConnectors(result.connectors);
        setConnectorsNote(result.note);
      })
      .catch(() => undefined);
  }, [toast]);

  useEffect(() => {
    if (user) setStylePrompt(user.stylePrompt);
  }, [user?.id]);

  const configuredModels = useMemo(
    () => (modelsData?.models ?? []).filter((model) => model.providerConfigured),
    [modelsData],
  );
  const providers = useMemo(() => {
    const map = new Map<string, { total: number; ready: number }>();
    for (const model of configuredModels) {
      const item = map.get(model.provider) ?? { total: 0, ready: 0 };
      item.total += 1;
      if (model.health === 'ready') item.ready += 1;
      map.set(model.provider, item);
    }
    return map;
  }, [configuredModels]);

  const savePersona = async () => {
    const name = personaName.trim();
    const prompt = personaPrompt.trim();
    if (!name || !prompt) return;
    try {
      const path = editingPersona ? `/api/profile/personas/${editingPersona}` : '/api/profile/personas';
      const method = editingPersona ? 'PATCH' : 'POST';
      const result = await api<{ user: UserProfile }>(path, { method, body: JSON.stringify({ name, prompt }) });
      setUser(result.user);
      setPersonaName('');
      setPersonaPrompt('');
      setEditingPersona(null);
      toast(editingPersona ? 'Персона обновлена' : 'Персона сохранена', 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Не удалось сохранить персону', 'error');
    }
  };

  const removePersona = async (persona: Persona) => {
    try {
      const result = await api<{ user: UserProfile }>(`/api/profile/personas/${persona.id}`, { method: 'DELETE' });
      setUser(result.user);
      if (editingPersona === persona.id) {
        setEditingPersona(null);
        setPersonaName('');
        setPersonaPrompt('');
      }
      toast('Персона удалена', 'info');
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Не удалось удалить персону', 'error');
    }
  };

  const savePrompt = async () => {
    setSavingPrompt(true);
    setPromptSaved(false);
    try {
      const result = await api<{ user: UserProfile }>('/api/profile', {
        method: 'PATCH',
        body: JSON.stringify({ stylePrompt }),
      });
      setUser(result.user);
      setPromptSaved(true);
      window.setTimeout(() => setPromptSaved(false), 2_500);
      toast('Стиль общения сохранён', 'success');
    } catch (saveError) {
      toast(saveError instanceof Error ? saveError.message : 'Не удалось сохранить', 'error');
    } finally {
      setSavingPrompt(false);
    }
  };

  const connect = async (connector: ConnectorType) => {
    setConnecting(connector.id);
    setToolResult(null);
    try {
      if (connector.connected) {
        const result = await api<{ user: UserProfile }>(`/api/mcp/connectors/${connector.id}`, { method: 'DELETE' });
        setUser(result.user);
        toast(`${connector.name} отключён`, 'info');
      } else {
        const result = await post<{ user: UserProfile }>(`/api/mcp/connectors/${connector.id}/connect`);
        setUser(result.user);
        toast(`${connector.name} подключён`, 'success');
      }
      const refreshed = await api<ConnectorsResponse>('/api/mcp/connectors');
      setConnectors(refreshed.connectors);
    } catch (connectError) {
      toast(connectError instanceof Error ? connectError.message : 'Ошибка коннектора', 'error');
    } finally {
      setConnecting(null);
    }
  };

  const testFilesystem = async () => {
    setTestingTool(true);
    setToolResult(null);
    try {
      const result = await post<{ result: unknown }>('/api/mcp/connectors/filesystem/tools/list_files');
      setToolResult(JSON.stringify(result.result, null, 2));
    } catch (toolError) {
      setToolResult(toolError instanceof Error ? toolError.message : 'Ошибка инструмента');
    } finally {
      setTestingTool(false);
    }
  };

  const onLogout = async () => {
    await logout();
    navigate('/login');
  };

  const onLogoutAll = async () => {
    if (!window.confirm('Выйти из аккаунта на всех устройствах, включая это?')) return;
    try {
      await post('/api/auth/logout-all');
    } catch (logoutError) {
      toast(logoutError instanceof Error ? logoutError.message : 'Не удалось выйти на всех устройствах', 'error');
      return;
    }
    setUser(null);
    navigate('/login');
  };

  return (
    <div className="settings-page">
      <header className="settings-top">
        <div>
          <span className="page-kicker"><Sparkles size={12} /> Настройки</span>
          <h1>Настройки улья</h1>
        </div>
        <div className="settings-top-user">
          {user?.avatarUrl ? <img src={user.avatarUrl} alt="" /> : <span className="avatar-fallback">{user?.name?.[0] ?? 'P'}</span>}
          <div><strong>{user?.name}</strong><small>{user?.email}</small></div>
        </div>
      </header>

      <div className="settings-layout">
        <aside className="settings-index">
          <span className="eyebrow">Разделы</span>
          {[
            ['profile', 'Профиль'],
            ['style', 'Стиль общения'],
            ['personas', 'Персоны'],
            ['agent', 'Агент'],
            ['appearance', 'Оформление'],
            ['models', 'Модельный пул'],
            ['connectors', 'MCP-коннекторы'],
            ['sandbox', 'Песочница'],
            ['account', 'Аккаунт'],
          ].map(([id, label]) => (
            <a key={id} href={`#${id}`}>{label}</a>
          ))}
          <div className="settings-index-meta">
            <ShieldCheck size={14} />
            <span>Секреты и ключи живут только в env бэкенда.</span>
          </div>
        </aside>

        <div className="settings-content">
          <section id="profile" className="settings-card profile-card">
            <div className="settings-card-head">
              <div>
                <span className="section-label"><CircleUserRound size={13} /> Профиль</span>
                <h2>Ваш профиль</h2>
              </div>
            </div>
            <div className="profile-row">
              <div className="profile-avatar">
                {user?.avatarUrl ? <img src={user.avatarUrl} alt="" /> : <span>{user?.name?.[0] ?? 'P'}</span>}
              </div>
              <div className="profile-info">
                <strong>{user?.name}</strong>
                <span>{user?.email}</span>
                <small>Профиль создан {user ? new Date(user.createdAt).toLocaleDateString('ru-RU') : '—'} · OAuth-сессия</small>
              </div>
              <span className="oauth-pill"><GoogleMini /> Google OAuth</span>
            </div>
            <p className="settings-hint">
              Вход только через Google. API-ключи провайдеров хранятся на сервере в <code>.env</code> и никогда не
              передаются в браузер или сгенерированный код.
            </p>
          </section>

          <section id="style" className="settings-card">
            <div className="settings-card-head">
              <div>
                <span className="section-label"><Wrench size={13} /> Характер</span>
                <h2>Стиль общения</h2>
                <p>Этот текст добавляется в системный промпт каждого запроса.</p>
              </div>
              <span className="char-count">{stylePrompt.length} / 4000</span>
            </div>
            <textarea
              className="style-textarea"
              value={stylePrompt}
              onChange={(event) => setStylePrompt(event.target.value.slice(0, 4000))}
              placeholder="Например: отвечай на «ты», сначала давай короткий вывод, потом детали. Не извиняйся без причины..."
              rows={5}
            />
            <div className="preset-row">
              {STYLE_PRESETS.map((preset) => (
                <button key={preset.name} className="preset-chip" onClick={() => setStylePrompt(preset.prompt)}>
                  {preset.name}
                </button>
              ))}
            </div>
            <div className="settings-actions">
              <span className="settings-hint">Подставляется в системный промпт и хранится в профиле.</span>
              <button className="btn btn--accent btn--small" onClick={() => void savePrompt()} disabled={savingPrompt}>
                {savingPrompt ? <Loader2 size={13} className="spin" /> : promptSaved ? <Check size={13} /> : <Save size={13} />}
                {promptSaved ? 'Сохранено' : 'Сохранить стиль'}
              </button>
            </div>
          </section>

          <section id="personas" className="settings-card">
            <div className="settings-card-head">
              <div>
                <span className="section-label"><Sparkles size={13} /> Персоны</span>
                <h2>Персоны</h2>
                <p>Сохранённые системные промпты. В чате их можно выбрать командой / или в меню.</p>
              </div>
            </div>
            <div className="persona-list">
              {(user?.personas ?? []).length === 0 && <p className="settings-hint">Пока пусто. Добавьте первую персону ниже.</p>}
              {(user?.personas ?? []).map((persona) => (
                <article key={persona.id} className="persona-row">
                  <div>
                    <strong>{persona.name}</strong>
                    <p>{persona.prompt}</p>
                  </div>
                  <div className="persona-row-actions">
                    <button className="btn btn--ghost btn--small" type="button" onClick={() => { setEditingPersona(persona.id); setPersonaName(persona.name); setPersonaPrompt(persona.prompt); }}>
                      Править
                    </button>
                    <button className="btn btn--danger btn--small" type="button" onClick={() => void removePersona(persona)}>
                      Удалить
                    </button>
                  </div>
                </article>
              ))}
            </div>
            <input className="persona-name" value={personaName} onChange={(event) => setPersonaName(event.target.value.slice(0, 40))} placeholder="Имя персоны" aria-label="Имя персоны" />
            <textarea className="style-textarea" value={personaPrompt} onChange={(event) => setPersonaPrompt(event.target.value.slice(0, 4000))} placeholder="Как эта персона должна отвечать…" rows={4} aria-label="Текст персоны" />
            <div className="settings-actions">
              <span className="settings-hint">{editingPersona ? 'Правка существующей персоны' : 'Новая персона сохранится в профиле'}</span>
              <button className="btn btn--accent btn--small" type="button" onClick={() => void savePersona()} disabled={!personaName.trim() || !personaPrompt.trim()}>
                <Save size={13} /> {editingPersona ? 'Обновить' : 'Добавить'}
              </button>
            </div>
          </section>

          <section id="agent" className="settings-card">
            <div className="settings-card-head">
              <div>
                <span className="section-label"><Wrench size={13} /> Агент</span>
                <h2>Агент</h2>
                <p>Какие инструменты модель может вызывать сама, и сколько шагов ей можно сделать.</p>
              </div>
            </div>
            <div className="agent-tools">
              {agentTools.map((tool) => (
                <label key={tool.name} className="agent-tool">
                  <input
                    type="checkbox"
                    checked={agentPrefs.tools[tool.name] !== false}
                    onChange={(event) =>
                      setAgentPrefs((current) => ({
                        ...current,
                        tools: { ...current.tools, [tool.name]: event.target.checked },
                      }))
                    }
                  />
                  <span>
                    <strong>{tool.title}</strong>
                    <small>{tool.ui}</small>
                  </span>
                </label>
              ))}
            </div>
            <label className="agent-steps">
              <span>Максимум шагов: {agentPrefs.maxSteps}</span>
              <input
                type="range"
                min={1}
                max={40}
                step={1}
                value={agentPrefs.maxSteps}
                aria-label="Максимум шагов агента"
                onChange={(event) => setAgentPrefs((current) => ({ ...current, maxSteps: Number(event.target.value) }))}
              />
            </label>
            <button
              type="button"
              className="btn btn--accent"
              disabled={savingAgent}
              onClick={() => {
                setSavingAgent(true);
                api<{ user: UserProfile }>('/api/profile', { method: 'PATCH', body: JSON.stringify({ agent: agentPrefs }) })
                  .then((result) => {
                    setUser(result.user);
                    if (result.user.agent) setAgentPrefs(result.user.agent);
                    toast('Настройки агента сохранены', 'success');
                  })
                  .catch((error: unknown) => toast(error instanceof Error ? error.message : 'Не удалось сохранить', 'error'))
                  .finally(() => setSavingAgent(false));
              }}
            >
              {savingAgent ? <Loader2 size={14} className="spin" /> : <Save size={14} />}
              Сохранить
            </button>
          </section>

          <section id="appearance" className="settings-card">
            <div className="settings-card-head">
              <div>
                <span className="section-label"><Sun size={13} /> Оформление</span>
                <h2>Оформление</h2>
                <p>Тема хранится в профиле и применяется через CSS-переменные.</p>
              </div>
            </div>
            <div className="theme-grid">
              <button className={`theme-card ${theme === 'dark' ? 'active' : ''}`} onClick={() => setTheme('dark')}>
                <span className="theme-preview theme-preview--dark"><i /><i /><i /></span>
                <span><Moon size={14} /> Тёмная</span>
              </button>
              <button className={`theme-card ${theme === 'light' ? 'active' : ''}`} onClick={() => setTheme('light')}>
                <span className="theme-preview theme-preview--light"><i /><i /><i /></span>
                <span><Sun size={14} /> Светлая</span>
              </button>
              <button className={`theme-card ${theme === 'system' ? 'active' : ''}`} onClick={() => setTheme('system')}>
                <span className="theme-preview theme-preview--light"><i /><i /><i /></span>
                <span><Sparkles size={14} /> Как в системе</span>
              </button>
            </div>
          </section>

          <section id="models" className="settings-card">
            <div className="settings-card-head">
              <div>
                <span className="section-label"><Cpu size={13} /> Пул</span>
                <h2>Модельный пул</h2>
                <p>Счётчики и окна сброса обновляются роутером до каждого запроса.</p>
              </div>
              <span className="models-configured">{configuredModels.length} доступно</span>
            </div>

            <div className="provider-strip">
              {Object.entries(modelsData?.providers ?? {}).map(([id, label]) => {
                const stats = providers.get(id);
                return (
                  <span key={id} className={`provider-chip ${stats ? 'provider-chip--on' : ''}`}>
                    <i /> {label}
                    <small>{stats ? `${stats.ready}/${stats.total}` : 'нет ключа'}</small>
                  </span>
                );
              })}
            </div>

            {modelsData?.demoNote && (
              <div className="settings-warning">
                <AlertTriangle size={15} />
                <span>{modelsData.demoNote}</span>
              </div>
            )}

            <div className="model-table">
              <div className="model-table-head">
                <span>модель</span><span>провайдер</span><span>контекст</span><span>rpm</span><span>rpd</span><span>статус</span>
              </div>
              {(modelsData?.models ?? []).filter((model) => model.providerConfigured).map((model) => {
                const rpm = Math.min(100, (model.quota.minuteUsed / model.quota.minuteLimit) * 100);
                const rpd = Math.min(100, (model.quota.dayUsed / model.quota.dayLimit) * 100);
                return (
                  <div className="model-row" key={model.id}>
                    <span className="model-name-cell">
                      <i style={{ background: model.color }} />
                      <span>{model.label}{model.demo && <em>демо</em>}</span>
                    </span>
                    <span>{modelsData?.providers[model.provider] ?? model.provider}</span>
                    <span>{Math.round(model.contextWindow / 1000)}k</span>
                    <span className="quota-cell">
                      <span className="quota-track"><i style={{ width: `${rpm}%`, background: model.color }} /></span>
                      <small>{model.quota.minuteUsed}/{model.quota.minuteLimit}</small>
                    </span>
                    <span className="quota-cell">
                      <span className="quota-track"><i style={{ width: `${rpd}%`, background: model.color }} /></span>
                      <small>{model.quota.dayUsed}/{model.quota.dayLimit}</small>
                    </span>
                    <span className={`health-pill health-pill--${model.health}`}>{model.health}</span>
                  </div>
                );
              })}
              {configuredModels.length === 0 && (
                <div className="model-table-empty">
                  <PlugZap size={18} />
                  <span>Ни один провайдер не настроен. Добавьте ключ в .env и перезапустите сервер.</span>
                </div>
              )}
            </div>

            <div className="quota-legend">
              <Clock3 size={12} />
              <span>Минутное окно сбрасывается каждые 60 секунд, дневное — в 00:00 UTC. При 429/402 роутер переходит на следующую модель.</span>
            </div>
          </section>

          <section id="connectors" className="settings-card">
            <div className="settings-card-head">
              <div>
                <span className="section-label"><PlugZap size={13} /> Подключения</span>
                <h2>MCP-коннекторы</h2>
                <p>Реестр инструментов с явными границами доступа. Секреты не уходят во фронтенд.</p>
              </div>
              <span className="mcp-count">{connectors.filter((connector) => connector.connected).length} подключено</span>
            </div>

            <div className="connector-grid">
              {connectors.map((connector) => {
                const Icon = CONNECTOR_ICONS[connector.id as keyof typeof CONNECTOR_ICONS] ?? PlugZap;
                return (
                  <div className={`connector-card ${connector.connected ? 'connector-card--on' : ''}`} key={connector.id}>
                    <div className="connector-top">
                      <span className="connector-icon"><Icon size={18} /></span>
                      <span className={`connector-status ${connector.status === 'available' ? 'connector-status--ready' : ''}`}>
                        {connector.status === 'available' ? 'available' : 'planned'}
                      </span>
                    </div>
                    <h3>{connector.name}</h3>
                    <p>{connector.description}</p>
                    <small className="connector-transport">{connector.transport}</small>
                    {connector.note && <p className="connector-todo">{connector.note}</p>}
                    <div className="connector-actions">
                      {connector.status === 'available' ? (
                        <>
                          <button
                            className={`btn btn--small ${connector.connected ? 'btn--ghost' : 'btn--accent'}`}
                            onClick={() => void connect(connector)}
                            disabled={connecting === connector.id}
                          >
                            {connecting === connector.id ? <Loader2 size={12} className="spin" /> : connector.connected ? <Trash2 size={12} /> : <PlugZap size={12} />}
                            {connector.connected ? 'Отключить' : 'Подключить'}
                          </button>
                          {connector.connected && (
                            <button className="btn btn--ghost btn--small" onClick={() => void testFilesystem()} disabled={testingTool}>
                              {testingTool ? <Loader2 size={12} className="spin" /> : <Terminal size={12} />}
                              Test tool
                            </button>
                          )}
                        </>
                      ) : (
                        <span className="planned-label">скоро · транспорт заложен</span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <p className="settings-hint">{connectorsNote}</p>
            {toolResult && (
              <div className="tool-output">
                <div className="tool-output-head"><Terminal size={12} /> результат list_files <button onClick={() => setToolResult(null)}>очистить</button></div>
                <pre>{toolResult}</pre>
              </div>
            )}
          </section>

          <section id="sandbox" className="settings-card">
            <div className="settings-card-head">
              <div>
                <span className="section-label"><HardDrive size={13} /> Песочница</span>
                <h2>Изоляция исполнения</h2>
                <p>Сгенерированный код никогда не выполняется в основном процессе API.</p>
              </div>
            </div>
            <div className="sandbox-grid">
              <div className="sandbox-room">
                <span className="sandbox-icon"><Cpu size={18} /></span>
                <div>
                  <strong>Runner: {modelsData?.sandbox.mode ?? '…'}</strong>
                  <p>{modelsData?.sandbox.note ?? 'Проверяем возможности окружения…'}</p>
                </div>
              </div>
              <div className="sandbox-checks">
                <span className={modelsData?.sandbox.process ? 'ok' : 'bad'}><Check size={12} /> права процесса</span>
                <span className={modelsData?.sandbox.docker ? 'ok' : 'muted'}>{modelsData?.sandbox.docker ? <Check size={12} /> : <AlertTriangle size={12} />} Docker без сети</span>
                <span className="ok"><Check size={12} /> песочница iframe для статики</span>
                <span className="ok"><Check size={12} /> запрет исходящих запросов</span>
              </div>
            </div>
            {!modelsData?.sandbox.docker && (
              <p className="settings-hint">
                Docker не найден. Для локального запуска код идёт в отдельном процессе. В продакшене включите Docker:
                это настоящая граница изоляции.
              </p>
            )}
          </section>

          <section id="account" className="settings-card account-card">
            <div>
              <span className="section-label"><CircleUserRound size={13} /> Аккаунт</span>
              <h2>Сессия</h2>
              <p>
                Google OAuth {authConfig?.googleConfigured ? 'настроен' : 'не настроен'} · dev-вход{' '}
                {authConfig?.devAuth ? 'включён' : 'выключен'} · cookie HttpOnly.
              </p>
            </div>
            <div className="account-actions">
              <button className="btn btn--ghost" onClick={() => void onLogout()}>
                <LogOut size={14} /> Выйти
              </button>
              <button className="btn btn--ghost" onClick={() => void onLogoutAll()}>
                <LogOut size={14} /> Выйти на всех устройствах
              </button>
            </div>
          </section>

          <footer className="settings-footer">
            <span>ModelHive · версия 0.1 · модели в одном улье</span>
            <a href="https://openrouter.ai/models?max_price=0" target="_blank" rel="noreferrer">каталог бесплатных моделей <ChevronRight size={12} /></a>
          </footer>
        </div>
      </div>
    </div>
  );
}

function GoogleMini() {
  return (
    <svg width="13" height="13" viewBox="0 0 18 18" aria-hidden="true">
      <path fill="#4285F4" d="M17.64 9.2c0-.64-.06-1.25-.16-1.84H9v3.48h4.84a4.14 4.14 0 0 1-1.8 2.72v2.26h2.92c1.7-1.57 2.68-3.88 2.68-6.62Z" />
      <path fill="#34A853" d="M9 18c2.43 0 4.47-.8 5.96-2.18l-2.92-2.26c-.8.54-1.84.86-3.04.86-2.34 0-4.32-1.58-5.03-3.7H.96v2.33A9 9 0 0 0 9 18Z" />
      <path fill="#FBBC05" d="M3.97 10.72a5.41 5.41 0 0 1 0-3.44V4.95H.96a9 9 0 0 0 0 8.1l3.01-2.33Z" />
      <path fill="#EA4335" d="M9 3.58c1.32 0 2.5.45 3.44 1.35l2.58-2.58C13.46.89 11.43 0 9 0A9 9 0 0 0 .96 4.95l3.01 2.33C4.68 5.16 6.66 3.58 9 3.58Z" />
    </svg>
  );
}
