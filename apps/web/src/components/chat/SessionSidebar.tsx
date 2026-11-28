import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Download, MessageSquare, MoreHorizontal, Pencil, Pin, Plus, Search, Trash2, X } from 'lucide-react';
import type { ChatSessionSummary } from '../../types';
import { formatDate } from '../../lib/api';

export function SessionSidebar({
  sessions,
  activeId,
  query,
  onQueryChange,
  onNew,
  onDelete,
  onRename,
  onPin,
  onExport,
  open,
  onClose,
  configuredCount,
  mock,
  loading,
}: {
  sessions: ChatSessionSummary[];
  activeId?: string;
  query: string;
  onQueryChange: (value: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onPin: (id: string, pinned: boolean) => void;
  onExport: (id: string) => void;
  open: boolean;
  onClose: () => void;
  configuredCount: number;
  mock: boolean;
  loading: boolean;
}) {
  const [menuId, setMenuId] = useState<string | null>(null);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menuId) return;
    const close = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuId(null);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [menuId]);

  const startRename = (session: ChatSessionSummary) => {
    setMenuId(null);
    setRenamingId(session.id);
    setRenameValue(session.title);
  };

  return (
    <aside className={`chat-sidebar ${open ? 'chat-sidebar--open' : ''}`}>
      <div className="chat-sidebar-head">
        <div>
          <span className="eyebrow">Диалоги</span>
          <h2>История</h2>
        </div>
        <div className="chat-sidebar-actions">
          <button className="icon-button mobile-only" onClick={onClose} aria-label="Закрыть историю">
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
        <span>⌘⇧O</span>
      </button>

      <label className="sidebar-search">
        <Search size={14} />
        <input
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder="Поиск по сообщениям"
          aria-label="Поиск по сообщениям"
        />
      </label>

      <div className="session-list">
        {loading && sessions.length === 0 ? (
          <div className="session-skeletons">
            {[0, 1, 2, 3].map((item) => (
              <span key={item} className="skeleton session-skeleton" />
            ))}
          </div>
        ) : sessions.length === 0 ? (
          <div className="sidebar-empty">
            <MessageSquare size={20} />
            <p>{query ? 'Ничего не нашлось' : 'Здесь появятся ваши диалоги'}</p>
          </div>
        ) : (
          sessions.map((session) => (
            <div key={session.id} className={`session-row ${session.id === activeId ? 'session-row--active' : ''}`}>
              {renamingId === session.id ? (
                <form
                  className="session-rename"
                  onSubmit={(event) => {
                    event.preventDefault();
                    const title = renameValue.trim();
                    if (title) onRename(session.id, title);
                    setRenamingId(null);
                  }}
                >
                  <input
                    value={renameValue}
                    onChange={(event) => setRenameValue(event.target.value)}
                    aria-label="Новое название"
                    autoFocus
                    maxLength={100}
                  />
                </form>
              ) : (
                <Link to={`/chat/${session.id}`} onClick={onClose}>
                  <span className="session-title">
                    {session.pinned && <Pin size={11} aria-label="Закреплено" />}
                    {session.title}
                  </span>
                  <span className="session-meta">
                    {formatDate(session.updatedAt)}
                    <i>·</i>
                    {session.messageCount} сообщ.
                  </span>
                </Link>
              )}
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
              <div className="session-menu" ref={menuId === session.id ? menuRef : undefined}>
                <button
                  className="session-menu-button"
                  aria-label="Действия с чатом"
                  aria-expanded={menuId === session.id}
                  onClick={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    setMenuId((current) => (current === session.id ? null : session.id));
                  }}
                >
                  <MoreHorizontal size={16} />
                </button>
                {menuId === session.id && (
                  <div className="session-menu-pop" role="menu">
                    <button type="button" role="menuitem" onClick={() => startRename(session)}>
                      <Pencil size={13} /> Переименовать
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuId(null);
                        onPin(session.id, !session.pinned);
                      }}
                    >
                      <Pin size={13} /> {session.pinned ? 'Открепить' : 'Закрепить'}
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuId(null);
                        onExport(session.id);
                      }}
                    >
                      <Download size={13} /> Скачать Markdown
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuId(null);
                        onDelete(session.id);
                      }}
                    >
                      <Trash2 size={13} /> Удалить
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))
        )}
      </div>

      <div className="chat-sidebar-foot">
        <div className="pool-indicator">
          <span className={`pool-dot ${configuredCount > 0 ? 'pool-dot--live' : ''}`} />
          <div>
            <strong>{configuredCount > 0 ? `${configuredCount} моделей в пуле` : 'нет ключей провайдеров'}</strong>
            <small>{mock ? 'демо включено · ключи на сервере' : 'ключи на сервере'}</small>
          </div>
        </div>
      </div>
    </aside>
  );
}
