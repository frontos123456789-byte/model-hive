import { useEffect, useMemo, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import { Menu, MessageSquare, PanelLeft, Plus, Search, Settings, SquarePen, X } from 'lucide-react';
import { api } from '../lib/api';
import type { ChatSessionSummary } from '../types';
import { BrandMark } from './Brand';
import { useApp } from '../state/AppContext';

function dayGroup(iso: string): string {
  const date = new Date(iso);
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const day = new Date(date);
  day.setHours(0, 0, 0, 0);
  const diff = (start.getTime() - day.getTime()) / 86_400_000;
  if (diff < 1) return 'Сегодня';
  if (diff < 2) return 'Вчера';
  if (diff < 7) return 'На этой неделе';
  return 'Раньше';
}

export function SidebarFab() {
  return (
    <button
      type="button"
      className="sidebar-fab"
      aria-label="Открыть меню"
      title="Меню"
      onClick={() => window.dispatchEvent(new CustomEvent('mh-open-sidebar'))}
    >
      <Menu size={16} strokeWidth={1.75} />
    </button>
  );
}

export function AppSidebar() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user, toast } = useApp();
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('mh-sidebar') === 'collapsed');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');

  const load = async (term = query) => {
    try {
      const suffix = term.trim() ? `?q=${encodeURIComponent(term.trim())}` : '';
      const result = await api<{ sessions: ChatSessionSummary[] }>(`/api/chat/sessions${suffix}`);
      setSessions(result.sessions);
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Не удалось загрузить историю', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const handle = window.setTimeout(() => void load(query), query.trim() ? 200 : 0);
    return () => window.clearTimeout(handle);
  }, [query]);

  useEffect(() => {
    const refresh = () => void load(query);
    const show = () => setOpen(true);
    const hide = () => setOpen(false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mh-sessions-changed', refresh);
    window.addEventListener('mh-open-sidebar', show);
    window.addEventListener('mh-close-sidebar', hide);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mh-sessions-changed', refresh);
      window.removeEventListener('mh-open-sidebar', show);
      window.removeEventListener('mh-close-sidebar', hide);
      window.removeEventListener('keydown', onKey);
    };
  }, [query]);

  const groups = useMemo(() => {
    const pinned = sessions.filter((session) => session.pinned);
    const rest = sessions.filter((session) => !session.pinned);
    const order = ['Сегодня', 'Вчера', 'На этой неделе', 'Раньше'];
    const map = new Map<string, ChatSessionSummary[]>();
    for (const session of rest) {
      const key = dayGroup(session.updatedAt);
      map.set(key, [...(map.get(key) ?? []), session]);
    }
    return { pinned, sections: order.filter((key) => map.has(key)).map((key) => ({ key, items: map.get(key) ?? [] })) };
  }, [sessions]);

  const activeId = location.pathname.startsWith('/chat/') ? location.pathname.split('/')[2] : undefined;

  const toggleCollapsed = () => {
    setCollapsed((value) => {
      const next = !value;
      localStorage.setItem('mh-sidebar', next ? 'collapsed' : 'open');
      return next;
    });
  };

  const remove = async (sessionId: string) => {
    try {
      await api(`/api/chat/sessions/${sessionId}`, { method: 'DELETE' });
      if (sessionId === activeId) {
        window.dispatchEvent(new CustomEvent('mh-new-chat'));
        navigate('/chat');
      }
      await load();
      toast('Диалог удалён', 'info', {
        duration: 8000,
        action: {
          label: 'Вернуть',
          onClick: () => {
            void api(`/api/chat/sessions/${sessionId}/restore`, { method: 'POST', body: '{}' })
              .then(() => load())
              .then(() => toast('Диалог восстановлен', 'success'))
              .catch((error: unknown) => toast(error instanceof Error ? error.message : 'Не удалось вернуть', 'error'));
          },
        },
      });
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Не удалось удалить', 'error');
    }
  };

  const pin = async (sessionId: string, pinned: boolean) => {
    try {
      await api(`/api/chat/sessions/${sessionId}`, { method: 'PATCH', body: JSON.stringify({ pinned }) });
      await load();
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

  const rename = async (sessionId: string, title: string) => {
    try {
      await api(`/api/chat/sessions/${sessionId}`, { method: 'PATCH', body: JSON.stringify({ title }) });
      window.dispatchEvent(new CustomEvent('mh-session-renamed', { detail: { id: sessionId, title } }));
      await load();
    } catch (error) {
      toast(error instanceof Error ? error.message : 'Не удалось переименовать', 'error');
    }
  };

  return (
    <>
      {open && <button className="sidebar-scrim" aria-label="Закрыть меню" onClick={() => setOpen(false)} />}
      <aside className={`app-sidebar ${open ? 'app-sidebar--open' : ''} ${collapsed ? 'app-sidebar--collapsed' : ''}`}>
        <div className="app-sidebar-top">
          <NavLink to="/chat" className="sidebar-logo" aria-label="ModelHive" onClick={() => setOpen(false)}>
            <BrandMark size={22} />
            <span>ModelHive</span>
          </NavLink>
          <button type="button" className="icon-button sidebar-collapse" onClick={toggleCollapsed} aria-label="Свернуть меню" title="Свернуть меню">
            <PanelLeft size={16} strokeWidth={1.75} />
          </button>
          <button type="button" className="icon-button sidebar-close" onClick={() => setOpen(false)} aria-label="Закрыть меню">
            <X size={16} strokeWidth={1.75} />
          </button>
        </div>

        <div className="mode-switch" role="tablist" aria-label="Режим">
          <NavLink to="/chat" role="tab" className={({ isActive }) => (isActive ? 'active' : '')} onClick={() => setOpen(false)}>
            <MessageSquare size={16} strokeWidth={1.75} /> Чат
          </NavLink>
          <NavLink to="/code" role="tab" className={({ isActive }) => (isActive ? 'active' : '')} onClick={() => setOpen(false)}>
            <SquarePen size={16} strokeWidth={1.75} /> Код
          </NavLink>
        </div>

        <button
          type="button"
          className="new-chat-button"
          title="Новый чат (Ctrl+Shift+O)"
          onClick={() => {
            window.dispatchEvent(new CustomEvent('mh-new-chat'));
            navigate('/chat');
            setOpen(false);
          }}
        >
          <Plus size={16} strokeWidth={1.75} />
          Новый чат
        </button>

        <label className="sidebar-search">
          <Search size={16} strokeWidth={1.75} />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Поиск"
            aria-label="Поиск по диалогам"
          />
        </label>

        <div className="session-list">
          {loading && sessions.length === 0 ? (
            <div className="session-skeletons">
              {[0, 1, 2, 3, 4].map((item) => <span key={item} className="skeleton session-skeleton" />)}
            </div>
          ) : sessions.length === 0 ? (
            <p className="sidebar-empty-note">{query ? 'Ничего не нашлось' : 'Пока нет диалогов'}</p>
          ) : (
            <>
              {groups.pinned.length > 0 && (
                <section>
                  <h3>Закреплённые</h3>
                  {groups.pinned.map((session) => (
                    <SessionLink
                      key={session.id}
                      session={session}
                      active={session.id === activeId}
                      renaming={renamingId === session.id}
                      renameValue={renameValue}
                      onRenameValue={setRenameValue}
                      onOpen={() => setOpen(false)}
                      onStartRename={() => {
                        setRenamingId(session.id);
                        setRenameValue(session.title);
                      }}
                      onCommit={() => {
                        const title = renameValue.trim();
                        setRenamingId(null);
                        if (title) void rename(session.id, title);
                      }}
                      onDelete={() => void remove(session.id)}
                      onPin={() => void pin(session.id, !session.pinned)}
                      onExport={() => void exportSession(session.id)}
                    />
                  ))}
                </section>
              )}
              {groups.sections.map((section) => (
                <section key={section.key}>
                  <h3>{section.key}</h3>
                  {section.items.map((session) => (
                    <SessionLink
                      key={session.id}
                      session={session}
                      active={session.id === activeId}
                      renaming={renamingId === session.id}
                      renameValue={renameValue}
                      onRenameValue={setRenameValue}
                      onOpen={() => setOpen(false)}
                      onStartRename={() => {
                        setRenamingId(session.id);
                        setRenameValue(session.title);
                      }}
                      onCommit={() => {
                        const title = renameValue.trim();
                        setRenamingId(null);
                        if (title) void rename(session.id, title);
                      }}
                      onDelete={() => void remove(session.id)}
                      onPin={() => void pin(session.id, !session.pinned)}
                      onExport={() => void exportSession(session.id)}
                    />
                  ))}
                </section>
              ))}
            </>
          )}
        </div>

        <div className="app-sidebar-foot">
          <NavLink to="/settings" className="sidebar-user" onClick={() => setOpen(false)}>
            <span className="sidebar-avatar">{user?.name?.[0] ?? 'П'}</span>
            <span>
              <strong>{user?.name ?? 'Профиль'}</strong>
              <small>Настройки</small>
            </span>
            <Settings size={16} strokeWidth={1.75} />
          </NavLink>
        </div>
      </aside>
      <SidebarFab />
    </>
  );
}

function SessionLink({
  session,
  active,
  renaming,
  renameValue,
  onRenameValue,
  onOpen,
  onStartRename,
  onCommit,
  onDelete,
  onPin,
  onExport,
}: {
  session: ChatSessionSummary;
  active: boolean;
  renaming: boolean;
  renameValue: string;
  onRenameValue: (value: string) => void;
  onOpen: () => void;
  onStartRename: () => void;
  onCommit: () => void;
  onDelete: () => void;
  onPin: () => void;
  onExport: () => void;
}) {
  if (renaming) {
    return (
      <form
        className="session-rename"
        onSubmit={(event) => {
          event.preventDefault();
          onCommit();
        }}
      >
        <input value={renameValue} onChange={(event) => onRenameValue(event.target.value)} aria-label="Новое название" autoFocus maxLength={100} />
      </form>
    );
  }
  return (
    <div className={`session-row ${active ? 'session-row--active' : ''}`}>
      <NavLink to={`/chat/${session.id}`} onClick={onOpen} title={session.title}>
        <span className="session-title">{session.title}</span>
      </NavLink>
      <div className="session-menu">
        <button type="button" className="session-menu-button" aria-label="Действия с чатом">
          …
        </button>
        <div className="session-menu-pop" role="menu">
          <button type="button" onClick={onStartRename}>Переименовать</button>
          <button type="button" onClick={onPin}>{session.pinned ? 'Открепить' : 'Закрепить'}</button>
          <button type="button" onClick={onExport}>Скачать</button>
          <button type="button" onClick={onDelete}>Удалить</button>
        </div>
      </div>
    </div>
  );
}
