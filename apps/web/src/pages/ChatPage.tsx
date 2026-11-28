import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  AlertTriangle,
  Braces,
  Languages,
  Lightbulb,
  Menu,
  MessageSquarePlus,
  RefreshCw,
  Route,
  Sparkles,
  Zap,
} from 'lucide-react';
import { api, post } from '../lib/api';
import { streamChat, streamEdit, streamRegenerate, type ChatRequestOptions } from '../lib/sse';
import type {
  ChatMessage,
  ChatRouting,
  ChatSession,
  ChatSessionSummary,
  ChatStreamState,
  ModelsResponse,
  TaskKind,
} from '../types';
import { useApp } from '../state/AppContext';
import { SessionSidebar } from '../components/chat/SessionSidebar';
import { MessageItem, StreamingMessage } from '../components/chat/MessageItem';
import { Composer, type ComposerRouting } from '../components/chat/Composer';

const SUGGESTIONS = [
  {
    icon: Braces,
    kicker: 'CODE',
    title: 'Собрать debounce',
    prompt: 'Напиши TypeScript-утилиту debounce с типами, отменой и тестами на Vitest. Объясни краевые случаи.',
  },
  {
    icon: Route,
    kicker: 'ARCHITECTURE',
    title: 'SSE или WebSocket',
    prompt: 'Сравни SSE и WebSocket для стриминга ответов AI: задержки, реконнект, прокси, масштабирование. Дай рекомендацию для Fastify.',
  },
  {
    icon: Languages,
    kicker: 'TRANSLATE',
    title: 'Перевод с характером',
    prompt: 'Переведи на английский: «Хороший интерфейс не просит внимания, он его возвращает». Предложи три варианта тона.',
  },
  {
    icon: Lightbulb,
    kicker: 'REASONING',
    title: 'Разобрать компромисс',
    prompt: 'Помоги выбрать: один мощный агент или три параллельные модели с режиссёром? Разбери стоимость, качество и задержку.',
  },
];

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAbort(error: unknown): boolean {
  return error instanceof DOMException && error.name === 'AbortError';
}

export function ChatPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { toast, authConfig, user } = useApp();
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [session, setSession] = useState<ChatSession | null>(null);
  const [query, setQuery] = useState('');
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
  const [loadingSession, setLoadingSession] = useState(false);
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [routing, setRouting] = useState<ComposerRouting>({ mode: 'auto', modelId: null, temperature: 0.7, personaId: null, agent: true });
  const [announce, setAnnounce] = useState('');
  const [draft, setDraft] = useState('');
  const [pendingUser, setPendingUser] = useState<ChatMessage | null>(null);
  const [stream, setStream] = useState<ChatStreamState | null>(null);
  const [busy, setBusy] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [modelsData, setModelsData] = useState<ModelsResponse | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const nearBottom = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const sessionRef = useRef<ChatSession | null>(null);
  const streamRef = useRef<ChatStreamState | null>(null);
  const activeId = id ?? session?.id;

  const models = modelsData?.models ?? [];
  const activeModels = useMemo(() => models.filter((model) => model.providerConfigured), [models]);
  const lastAssistant = useMemo(() => {
    const messages = session?.messages ?? [];
    return [...messages].reverse().find((message) => message.role === 'assistant');
  }, [session]);
  const lastModel = lastAssistant ? models.find((model) => model.id === lastAssistant.modelId) : null;

  const loadSessions = useCallback(async (term = '') => {
    try {
      const suffix = term.trim() ? `?q=${encodeURIComponent(term.trim())}` : '';
      const result = await api<{ sessions: ChatSessionSummary[] }>(`/api/chat/sessions${suffix}`);
      setSessions(result.sessions);
      setSessionsError(null);
    } catch (error) {
      setSessionsError(error instanceof Error ? error.message : 'Не удалось загрузить историю');
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  const loadModels = useCallback(() => {
    api<ModelsResponse>('/api/models')
      .then((data) => {
        setModelsData(data);
        setModelsError(null);
      })
      .catch((error: unknown) => {
        setModelsError(error instanceof Error ? error.message : 'Не удалось загрузить модели');
      });
  }, []);

  const loadSession = useCallback(async (sessionId: string, silent = false) => {
    if (!silent) setLoadingSession(true);
    try {
      const result = await api<{ session: ChatSession }>(`/api/chat/sessions/${sessionId}`);
      setSession(result.session);
      sessionRef.current = result.session;
      setSessionError(null);
    } catch (error) {
      setSession(null);
      sessionRef.current = null;
      setSessionError(error instanceof Error ? error.message : 'Не удалось загрузить диалог');
    } finally {
      if (!silent) setLoadingSession(false);
    }
  }, []);

  useEffect(() => {
    const handle = window.setTimeout(() => {
      void loadSessions(query);
    }, query.trim() ? 220 : 0);
    return () => window.clearTimeout(handle);
  }, [query, loadSessions]);

  useEffect(() => {
    loadModels();
  }, [loadModels]);

  useEffect(() => {
    if (!id) {
      setSession(null);
      sessionRef.current = null;
      setLoadingSession(false);
      return;
    }
    if (sessionRef.current?.id === id) return;
    void loadSession(id);
  }, [id, loadSession]);

  useEffect(() => {
    sessionRef.current = session;
  }, [session]);

  useEffect(() => {
    streamRef.current = stream;
  }, [stream]);

  useEffect(() => {
    const area = scrollRef.current;
    if (!area || !nearBottom.current) return;
    if (!stream?.content && !pendingUser && !session?.messages.length) return;
    area.scrollTo({ top: area.scrollHeight, behavior: 'smooth' });
  }, [stream?.content, session?.messages.length, pendingUser]);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  useEffect(() => {
    if (!session) return;
    const stored: ChatRouting | undefined = session.routing;
    setRouting({
      mode: stored?.modelId ? 'model' : stored?.mode && stored.mode !== 'model' ? stored.mode : 'auto',
      modelId: stored?.modelId ?? null,
      temperature: stored?.temperature ?? 0.7,
      personaId: stored?.personaId ?? null,
      agent: stored?.agent ?? true,
    });
  }, [session?.id]);

  const agentAvailable = useMemo(() => {
    if (routing.modelId) return Boolean(models.find((model) => model.id === routing.modelId)?.tools);
    return models.length === 0 || models.some((model) => model.providerConfigured && model.tools);
  }, [models, routing.modelId]);

  const requestOptions = useCallback((): ChatRequestOptions => {
    return {
      temperature: routing.temperature,
      preference: routing.mode === 'model' ? 'auto' : routing.mode,
      modelId: routing.mode === 'model' ? routing.modelId : null,
      personaId: routing.personaId,
      agent: routing.agent && agentAvailable,
    };
  }, [routing, agentAvailable]);

  const updateStream = (updater: (current: ChatStreamState) => ChatStreamState) => {
    setStream((current) => (current ? updater(current) : current));
  };

  const handleEvent = (event: { event: string; data: unknown }) => {
    const data = (event.data ?? {}) as Record<string, unknown>;
    if (event.event === 'classified') {
      setStream((current) =>
        current
          ? {
              ...current,
              task: data.task as TaskKind,
              confidence: typeof data.confidence === 'number' ? data.confidence : null,
            }
          : current,
      );
    } else if (event.event === 'route') {
      const model = data.model as ChatStreamState['model'];
      setStream((current) => (current ? { ...current, model } : current));
    } else if (event.event === 'warning') {
      setStream((current) =>
        current
          ? {
              ...current,
              warnings: [
                ...current.warnings,
                {
                  modelLabel: String(data.modelLabel ?? 'модель'),
                  message: String(data.message ?? 'переключение'),
                  status: Number(data.status ?? 0),
                },
              ],
            }
          : current,
      );
    } else if (event.event === 'reset') {
      setStream((current) => (current ? { ...current, content: '' } : current));
    } else if (event.event === 'tool') {
      const id = String(data.id ?? '');
      const phase = String(data.phase ?? '');
      setStream((current) => {
        if (!current) return current;
        const steps = [...current.steps];
        const index = steps.findIndex((step) => step.id === id);
        const next = {
          id,
          name: String(data.name ?? ''),
          summary: String(data.summary ?? ''),
          ok: phase === 'end' ? Boolean(data.ok) : undefined,
          preview: typeof data.preview === 'string' ? data.preview : undefined,
          href: typeof data.href === 'string' ? data.href : undefined,
        };
        if (index >= 0) steps[index] = { ...steps[index], ...next };
        else steps.push(next);
        const incoming = Array.isArray(data.sources) ? (data.sources as ChatStreamState['sources']) : [];
        const sources = [...current.sources];
        for (const source of incoming) {
          if (source?.url && !sources.some((item) => item.url === source.url)) sources.push(source);
        }
        return { ...current, steps, sources };
      });
    } else if (event.event === 'delta') {
      const chunk = String(data.content ?? '');
      if (chunk) setStream((current) => (current ? { ...current, content: current.content + chunk } : current));
    } else if (event.event === 'usage') {
      updateStream((current) => ({
        ...current,
        usage: {
          inputTokens: data.inputTokens as number | undefined,
          outputTokens: data.outputTokens as number | undefined,
        },
      }));
    } else if (event.event === 'error') {
      const message = String(data.message ?? 'Ошибка генерации');
      setAnnounce(message);
      updateStream((current) => ({ ...current, error: message, done: true }));
    } else if (event.event === 'stopped') {
      updateStream((current) => ({ ...current, stopped: true, done: true }));
    } else if (event.event === 'done') {
      const message = data.message as ChatMessage | undefined;
      setAnnounce(message?.content || 'Ответ готов');
      updateStream((current) => ({ ...current, done: true }));
    }
  };

  const beginStream = () => {
    const controller = new AbortController();
    abortRef.current = controller;
    nearBottom.current = true;
    setSidebarOpen(false);
    setBusy(true);
    setStream({ role: 'assistant', content: '', model: null, task: null, confidence: null, warnings: [], steps: [], sources: [] });
    return controller;
  };

  const finishStream = async (targetId?: string) => {
    await delay(550);
    if (targetId) {
      await loadSession(targetId, true);
      await loadSessions(query);
      if (id !== targetId) navigate(`/chat/${targetId}`, { replace: true });
    }
    setStream(null);
    setPendingUser(null);
    setBusy(false);
    abortRef.current = null;
  };

  const send = async (override?: string) => {
    const content = (override ?? draft).trim();
    if (!content || busy) return;
    setDraft('');
    setBusy(true);
    setSidebarOpen(false);
    nearBottom.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    const localUser: ChatMessage = {
      id: 'local-user',
      role: 'user',
      content,
      createdAt: new Date().toISOString(),
    };
    setPendingUser(localUser);
    setStream({
      role: 'assistant',
      content: '',
      model: null,
      task: null,
      confidence: null,
      warnings: [],
      steps: [],
      sources: [],
    });

    let target = sessionRef.current;
    let targetId = target?.id;
    try {
      if (!target) {
        const created = await post<{ session: ChatSession }>('/api/chat/sessions');
        target = { ...created.session, messages: [] };
        targetId = created.session.id;
        setSession(target);
        sessionRef.current = target;
      }

      await streamChat(target.id, content, controller.signal, handleEvent, requestOptions());
    } catch (error) {
      if (isAbort(error)) {
        toast('Генерация остановлена', 'info');
      } else {
        const message = error instanceof Error ? error.message : 'Не удалось получить ответ';
        setAnnounce(message);
        setStream((current) => (current ? { ...current, error: message, done: true } : current));
        toast(message, 'error');
        if (!targetId) setDraft(content);
      }
    } finally {
      await finishStream(targetId);
    }
  };

  const regenerate = async () => {
    const targetId = sessionRef.current?.id;
    if (!targetId || busy) return;
    const controller = beginStream();
    try {
      await streamRegenerate(targetId, controller.signal, handleEvent);
    } catch (error) {
      if (!isAbort(error)) {
        const message = error instanceof Error ? error.message : 'Не удалось повторить ответ';
        setAnnounce(message);
        toast(message, 'error');
      }
    } finally {
      await finishStream(targetId);
    }
  };

  const editMessage = async (messageId: string, content: string) => {
    const current = sessionRef.current;
    if (!current || busy) return;
    const index = current.messages.findIndex((message) => message.id === messageId);
    if (index < 0) return;
    setSession({ ...current, messages: current.messages.slice(0, index) });
    sessionRef.current = { ...current, messages: current.messages.slice(0, index) };
    setPendingUser({ id: 'local-user', role: 'user', content, createdAt: new Date().toISOString() });
    const controller = beginStream();
    try {
      await streamEdit(current.id, messageId, content, controller.signal, handleEvent, requestOptions());
    } catch (error) {
      if (!isAbort(error)) {
        const message = error instanceof Error ? error.message : 'Не удалось отправить правку';
        setAnnounce(message);
        toast(message, 'error');
      }
    } finally {
      await finishStream(current.id);
    }
  };

  const stop = () => {
    const controller = abortRef.current;
    const sessionId = sessionRef.current?.id;
    if (!controller) return;
    // Ask the server to cancel first: a proxy in front of the API may not
    // forward a client disconnect, which would let the model keep generating.
    // The server then sends "stopped" and saves the partial answer. Abort the
    // local stream as a fallback if that does not arrive quickly.
    const fallback = setTimeout(() => controller.abort(), 2_500);
    if (!sessionId) {
      clearTimeout(fallback);
      controller.abort();
      return;
    }
    post(`/api/chat/sessions/${sessionId}/stop`).catch(() => {
      clearTimeout(fallback);
      controller.abort();
    });
    controller.signal.addEventListener('abort', () => clearTimeout(fallback), { once: true });
  };

  const startNewChat = useCallback(() => {
    abortRef.current?.abort();
    setSession(null);
    sessionRef.current = null;
    setPendingUser(null);
    setStream(null);
    setBusy(false);
    setSessionError(null);
    setSidebarOpen(false);
    setDraft('');
    setRouting({ mode: 'auto', modelId: null, temperature: 0.7, personaId: null, agent: true });
    navigate('/chat');
  }, [navigate]);

  useEffect(() => {
    const onNew = () => startNewChat();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSidebarOpen(false);
    };
    window.addEventListener('mh-new-chat', onNew);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mh-new-chat', onNew);
      window.removeEventListener('keydown', onKey);
    };
  }, [startNewChat]);

  useEffect(() => {
    const sessionId = session?.id;
    if (!sessionId) return;
    const handle = window.setTimeout(() => {
      const body: ChatRouting = {
        mode: routing.modelId ? 'model' : routing.mode === 'model' ? 'auto' : routing.mode,
        modelId: routing.modelId,
        temperature: routing.temperature,
        personaId: routing.personaId,
        agent: routing.agent && agentAvailable,
      };
      void api(`/api/chat/sessions/${sessionId}`, { method: 'PATCH', body: JSON.stringify({ routing: body }) }).catch(() => undefined);
    }, 400);
    return () => window.clearTimeout(handle);
  }, [routing, session?.id, agentAvailable]);

  const removeSession = async (sessionId: string) => {
    try {
      await api(`/api/chat/sessions/${sessionId}`, { method: 'DELETE' });
      if (sessionId === activeId) startNewChat();
      await loadSessions(query);
      toast('Диалог удалён', 'info', {
        duration: 8000,
        action: {
          label: 'Вернуть',
          onClick: () => {
            void api(`/api/chat/sessions/${sessionId}/restore`, { method: 'POST', body: '{}' })
              .then(() => loadSessions(query))
              .then(() => toast('Диалог восстановлен', 'success'))
              .catch((error: unknown) => toast(error instanceof Error ? error.message : 'Не удалось вернуть', 'error'));
          },
        },
      });
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Не удалось удалить', 'error');
    }
  };

  const renameSession = async (sessionId: string, title: string) => {
    try {
      await api(`/api/chat/sessions/${sessionId}`, { method: 'PATCH', body: JSON.stringify({ title }) });
      if (sessionRef.current?.id === sessionId) setSession({ ...sessionRef.current, title });
      await loadSessions(query);
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Не удалось переименовать', 'error');
    }
  };

  const pinSession = async (sessionId: string, pinned: boolean) => {
    try {
      await api(`/api/chat/sessions/${sessionId}`, { method: 'PATCH', body: JSON.stringify({ pinned }) });
      await loadSessions(query);
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Не удалось закрепить', 'error');
    }
  };

  const exportSession = async (sessionId: string) => {
    try {
      const response = await fetch(`/api/chat/sessions/${sessionId}/export`, { credentials: 'same-origin' });
      if (!response.ok) throw new Error('Не удалось скачать чат');
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'chat.md';
      link.click();
      URL.revokeObjectURL(url);
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Не удалось скачать чат', 'error');
    }
  };

  const onScroll = () => {
    const area = scrollRef.current;
    if (!area) return;
    nearBottom.current = area.scrollHeight - area.scrollTop - area.clientHeight < 120;
  };

  const messages = session?.messages ?? [];
  const showEmpty = !loadingSession && !sessionError && messages.length === 0 && !pendingUser && !stream;
  const lastAssistantId = [...messages].reverse().find((message) => message.role === 'assistant')?.id;
  const cooling = models.filter((model) => model.health === 'cooling' || model.health === 'limited');
  const readyCount = models.filter((model) => model.providerConfigured && model.health === 'ready').length;
  const showModelBanner = Boolean(modelsError) || Boolean(modelsData && readyCount === 0) || cooling.length > 0;
  const headerTitle = session?.title ?? (busy ? 'Новый диалог' : 'Новый диалог');
  const poolCount = activeModels.length;

  return (
    <div className="chat-page">
      <SessionSidebar
        sessions={sessions}
        activeId={activeId}
        query={query}
        onQueryChange={setQuery}
        onNew={startNewChat}
        onDelete={(sessionId) => void removeSession(sessionId)}
        onRename={(sessionId, title) => void renameSession(sessionId, title)}
        onPin={(sessionId, pinned) => void pinSession(sessionId, pinned)}
        onExport={(sessionId) => void exportSession(sessionId)}
        open={sidebarOpen}
        onClose={() => setSidebarOpen(false)}
        configuredCount={poolCount}
        mock={Boolean(authConfig?.mockProvider)}
        loading={loadingSessions}
      />
      {sidebarOpen && <button className="sidebar-scrim" onClick={() => setSidebarOpen(false)} aria-label="Закрыть" />}

      <section className="chat-main">
        <header className="page-topbar">
          <button className="icon-button mobile-only" onClick={() => setSidebarOpen(true)} aria-label="История">
            <Menu size={19} />
          </button>
          <div className="topbar-title">
            <span className="page-kicker"><MessageSquarePlus size={12} /> CHAT</span>
            <h1 title={headerTitle}>{headerTitle}</h1>
          </div>
          <div className="topbar-meta">
            {stream?.model ? (
              <div className="live-route">
                <span className="live-route-dot" style={{ background: stream.model.color }} />
                <span className="live-route-label">{stream.model.label}</span>
                <span className="live-route-task">{stream.task ?? 'routing'}</span>
              </div>
            ) : lastAssistant?.modelLabel ? (
              <div className="live-route live-route--idle">
                <span className="live-route-dot" style={{ background: lastModel?.color ?? 'var(--accent)' }} />
                <span className="live-route-label">{lastAssistant.modelLabel}</span>
                <span className="live-route-task">last route</span>
              </div>
            ) : (
              <div className="pool-pill">
                <span className={`pool-dot ${poolCount ? 'pool-dot--live' : ''}`} />
                <span>{poolCount ? `${poolCount} моделей · auto-route` : 'нет провайдеров'}</span>
              </div>
            )}
            <button className="icon-button mobile-only" onClick={startNewChat} aria-label="Новый диалог">
              <MessageSquarePlus size={18} />
            </button>
          </div>
        </header>

        {showModelBanner && (
          <div className="models-banner" role="status">
            <AlertTriangle size={16} />
            <div>
              <strong>{modelsError ? 'Модели недоступны' : readyCount === 0 ? 'Сейчас некому ответить' : 'Часть моделей на паузе'}</strong>
              <p>
                {modelsError ?? (readyCount === 0 ? 'Провайдеры не настроены или все модели остывают.' : 'Роутер пропустит их и возьмёт следующую.')}
              </p>
              {cooling.length > 0 && (
                <ul>
                  {cooling.map((model) => (
                    <li key={model.id}>
                      {model.label}
                      {model.cooldownUntil ? ` · до ${new Date(model.cooldownUntil).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}` : ' · лимит'}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <button className="btn btn--ghost btn--small" type="button" onClick={loadModels}>
              <RefreshCw size={13} /> Повторить
            </button>
          </div>
        )}
        {sessionsError && <p className="history-error">{sessionsError}</p>}
        <div className="sr-only" aria-live="polite" aria-atomic="true">{announce}</div>

        <div className="message-scroll" ref={scrollRef} onScroll={onScroll}>
          {loadingSession ? (
            <div className="chat-loading">
              <span className="spinner" />
              <p>Загружаем диалог</p>
            </div>
          ) : sessionError ? (
            <div className="chat-loading">
              <AlertTriangle size={18} />
              <p>{sessionError}</p>
              {id && (
                <button className="btn btn--ghost btn--small" type="button" onClick={() => void loadSession(id)}>
                  Повторить
                </button>
              )}
            </div>
          ) : showEmpty ? (
            <div className="chat-empty">
              <div className="chat-empty-hero">
                <span className="eyebrow"><Sparkles size={13} /> MODEL MESH / READY</span>
                <h2>
                  Спросите.
                  <br />
                  <span>Мы найдём подходящий мозг.</span>
                </h2>
                <p>
                  Классификатор за миллисекунды определит тип задачи, выберет бесплатную модель из пула
                  и переключит её, если лимит закончится.
                </p>
              </div>

              <div className="suggestion-grid">
                {SUGGESTIONS.map((suggestion) => (
                  <button
                    key={suggestion.title}
                    className="suggestion-card"
                    onClick={() => void send(suggestion.prompt)}
                  >
                    <span className="suggestion-icon"><suggestion.icon size={16} /></span>
                    <span className="suggestion-kicker">{suggestion.kicker}</span>
                    <strong>{suggestion.title}</strong>
                    <p>{suggestion.prompt}</p>
                    <span className="suggestion-go">→</span>
                  </button>
                ))}
              </div>

              <div className="pool-strip">
                <div className="pool-strip-head">
                  <span><Zap size={13} /> Сейчас в пуле</span>
                  <span>{poolCount ? `${poolCount} моделей` : 'подключите ключи'}</span>
                </div>
                <div className="pool-models">
                  {activeModels.slice(0, 8).map((model) => (
                    <span className="pool-chip" key={model.id} title={`${model.description} · ${model.quota.minuteUsed}/${model.quota.minuteLimit} rpm`}>
                      <i style={{ background: model.color }} />
                      {model.label}
                    </span>
                  ))}
                  {activeModels.length === 0 && (
                    <span className="pool-empty">Нет доступных моделей: на сервере не настроены ключи провайдеров (OPENROUTER_API_KEY / GROQ_API_KEY …). Ответы сейчас невозможны.</span>
                  )}
                </div>
                {authConfig?.mockProvider && (
                  <p className="pool-demo-note">Сейчас включён demo-провайдер: ответы генерирует локальный движок ModelHive, не внешняя модель.</p>
                )}
              </div>
            </div>
          ) : (
            <div className="message-feed">
              {messages.map((message) => (
                <MessageItem
                  key={message.id}
                  message={message}
                  models={models}
                  onEdit={!busy && message.role === 'user' ? (content) => void editMessage(message.id, content) : undefined}
                  onRegenerate={!busy && message.id === lastAssistantId ? () => void regenerate() : undefined}
                  onRetry={!busy && message.id === lastAssistantId ? () => void regenerate() : undefined}
                />
              ))}
              {pendingUser && <MessageItem message={pendingUser} models={models} />}
              {stream && <StreamingMessage stream={stream} models={models} />}
            </div>
          )}
        </div>

        <div className="composer-area">
          <Composer
            value={draft}
            onChange={setDraft}
            onSend={() => void send()}
            onStop={stop}
            busy={busy}
            placeholder={session ? 'Продолжите диалог…' : 'Опишите задачу — ModelHive выберет модель…'}
            models={models}
            routing={routing}
            onRoutingChange={setRouting}
            personas={user?.personas ?? []}
            agentAvailable={agentAvailable}
          />
          <div className="composer-under">
            <span>Модель выбирается автоматически · ключи провайдеров не попадают в браузер</span>
            <span className="composer-under-right">
              {lastAssistant?.route?.usage?.outputTokens
                ? `последний ответ: ${lastAssistant.route.usage.outputTokens} tok`
                : 'SSE stream · auto fallback'}
            </span>
          </div>
        </div>
      </section>
    </div>
  );
}
