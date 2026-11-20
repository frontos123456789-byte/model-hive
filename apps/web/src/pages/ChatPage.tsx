import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import {
  Braces,
  Languages,
  Lightbulb,
  Menu,
  MessageSquarePlus,
  Route,
  Sparkles,
  Zap,
} from 'lucide-react';
import { api, post } from '../lib/api';
import { streamChat } from '../lib/sse';
import type {
  ChatMessage,
  ChatSession,
  ChatSessionSummary,
  ChatStreamState,
  ModelsResponse,
  TaskKind,
} from '../types';
import { useApp } from '../state/AppContext';
import { SessionSidebar } from '../components/chat/SessionSidebar';
import { MessageItem, StreamingMessage } from '../components/chat/MessageItem';
import { Composer } from '../components/chat/Composer';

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
  const { toast, authConfig } = useApp();
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [session, setSession] = useState<ChatSession | null>(null);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [loadingSession, setLoadingSession] = useState(false);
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

  const loadSessions = useCallback(async () => {
    try {
      const result = await api<{ sessions: ChatSessionSummary[] }>('/api/chat/sessions');
      setSessions(result.sessions);
    } catch {
      // The visible error state is handled by the session load.
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  const loadSession = useCallback(async (sessionId: string, silent = false) => {
    if (!silent) setLoadingSession(true);
    try {
      const result = await api<{ session: ChatSession }>(`/api/chat/sessions/${sessionId}`);
      setSession(result.session);
      sessionRef.current = result.session;
    } catch {
      setSession(null);
      sessionRef.current = null;
      toast('Диалог не найден', 'error');
      navigate('/chat', { replace: true });
    } finally {
      if (!silent) setLoadingSession(false);
    }
  }, [navigate, toast]);

  useEffect(() => {
    void loadSessions();
    api<ModelsResponse>('/api/models')
      .then(setModelsData)
      .catch(() => undefined);
  }, [loadSessions]);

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
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'n') {
        event.preventDefault();
        startNewChat();
      }
      if (event.key === 'Escape') setSidebarOpen(false);
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  });

  const updateStream = (updater: (current: ChatStreamState) => ChatStreamState) => {
    setStream((current) => (current ? updater(current) : current));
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

      await streamChat(target.id, content, controller.signal, (event) => {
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
          updateStream((current) => ({
            ...current,
            error: String(data.message ?? 'Ошибка генерации'),
            done: true,
          }));
        } else if (event.event === 'stopped') {
          updateStream((current) => ({ ...current, stopped: true, done: true }));
        } else if (event.event === 'done') {
          updateStream((current) => ({ ...current, done: true }));
        }
      });
    } catch (error) {
      if (isAbort(error)) {
        toast('Генерация остановлена', 'info');
      } else {
        const message = error instanceof Error ? error.message : 'Не удалось получить ответ';
        setStream((current) => (current ? { ...current, error: message, done: true } : current));
        toast(message, 'error');
        if (!targetId) setDraft(content);
      }
    } finally {
      await delay(550);
      if (targetId) {
        await loadSession(targetId, true);
        await loadSessions();
        if (id !== targetId) navigate(`/chat/${targetId}`, { replace: true });
      }
      setStream(null);
      setPendingUser(null);
      setBusy(false);
      abortRef.current = null;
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

  const startNewChat = () => {
    abortRef.current?.abort();
    setSession(null);
    sessionRef.current = null;
    setPendingUser(null);
    setStream(null);
    setBusy(false);
    setSidebarOpen(false);
    setDraft('');
    navigate('/chat');
  };

  const removeSession = async (sessionId: string) => {
    if (!window.confirm('Удалить этот диалог?')) return;
    try {
      await api(`/api/chat/sessions/${sessionId}`, { method: 'DELETE' });
      if (sessionId === activeId) startNewChat();
      await loadSessions();
      toast('Диалог удалён', 'success');
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Не удалось удалить', 'error');
    }
  };

  const onScroll = () => {
    const area = scrollRef.current;
    if (!area) return;
    nearBottom.current = area.scrollHeight - area.scrollTop - area.clientHeight < 120;
  };

  const messages = session?.messages ?? [];
  const showEmpty = !loadingSession && messages.length === 0 && !pendingUser && !stream;
  const headerTitle = session?.title ?? (busy ? 'Новый диалог' : 'Новый диалог');
  const poolCount = activeModels.length;

  return (
    <div className="chat-page">
      <SessionSidebar
        sessions={sessions}
        activeId={activeId}
        onNew={startNewChat}
        onDelete={(sessionId) => void removeSession(sessionId)}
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

        <div className="message-scroll" ref={scrollRef} onScroll={onScroll}>
          {loadingSession ? (
            <div className="chat-loading">
              <span className="spinner" />
              <p>Загружаем диалог</p>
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
                <MessageItem key={message.id} message={message} models={models} />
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
