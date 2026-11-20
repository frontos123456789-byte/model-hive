import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { MessageSquare, Plus, Search, Trash2, X } from 'lucide-react';
import type { ChatSessionSummary } from '../../types';
import { formatDate } from '../../lib/api';

export function SessionSidebar({
  sessions,
  activeId,
  onNew,
  onDelete,
  open,
  onClose,
  configuredCount,
  mock,
  loading,
}: {
  sessions: ChatSessionSummary[];
  activeId?: string;
  onNew: () => void;
  onDelete: (id: string) => void;
  open: boolean;
  onClose: () => void;
  configuredCount: number;
  mock: boolean;
  loading: boolean;
}) {
  const [query, setQuery] = useState('');
  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return sessions;
    return sessions.filter(
      (session) => session.title.toLowerCase().includes(term) || session.lastSnippet.toLowerCase().includes(term),
    );
  }, [sessions, query]);

  return (
    <aside className={`chat-sidebar ${open ? 'chat-sidebar--open' : ''}`}>
      <div className="chat-sidebar-head">
        <div>
          <span className="eyebrow">THREADS</span>
          <h2>История</h2>
        </div>
        <div className="chat-sidebar-actions">
          <button className="icon-button" onClick={onClose} aria-label="Закрыть историю">
            <X size={17} />
          </button>
          <button className="icon-button icon-button--accent" onClick={onNew} aria-label="Новый чат" title="Новый чат">
            <Plus size={17} />
          </button>
        </div>
      </div>

      <button className="new-chat-button" onClick={onNew}>
        <Plus size={15} />
        Новый диалог
        <span>⌘ N</span>
      </button>

      <label className="sidebar-search">
        <Search size={14} />
        <input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Поиск по истории"
          aria-label="Поиск по истории"
        />
      </label>

      <div className="session-list">
        {loading && sessions.length === 0 ? (
          <div className="session-skeletons">
            {[0, 1, 2, 3].map((item) => (
              <span key={item} className="skeleton session-skeleton" />
            ))}
          </div>
        ) : filtered.length === 0 ? (
          <div className="sidebar-empty">
            <MessageSquare size={20} />
            <p>{query ? 'Ничего не нашлось' : 'Здесь появятся ваши диалоги'}</p>
          </div>
        ) : (
          filtered.map((session) => (
            <div key={session.id} className={`session-row ${session.id === activeId ? 'session-row--active' : ''}`}>
              <Link to={`/chat/${session.id}`} onClick={onClose}>
                <span className="session-title">{session.title}</span>
                <span className="session-meta">
                  {formatDate(session.updatedAt)}
                  <i>·</i>
                  {session.messageCount} сообщ.
                </span>
              </Link>
              <button
                className="session-delete"
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  onDelete(session.id);
                }}
                aria-label="Удалить чат"
              >
                <Trash2 size={13} />
              </button>
            </div>
          ))
        )}
      </div>

      <div className="chat-sidebar-foot">
        <div className="pool-indicator">
          <span className={`pool-dot ${configuredCount > 0 ? 'pool-dot--live' : ''}`} />
          <div>
            <strong>{configuredCount > 0 ? `${configuredCount} моделей в пуле` : 'нет ключей провайдеров'}</strong>
            <small>{mock ? 'demo включён · ключи на сервере' : 'ключи на сервере'}</small>
          </div>
        </div>
      </div>
    </aside>
  );
}
