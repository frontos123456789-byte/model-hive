import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import type { ChatSessionSummary } from '../types';
import { useApp } from '../state/AppContext';

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate();
  const { resolvedTheme, setTheme } = useApp();
  const [query, setQuery] = useState('');
  const [sessions, setSessions] = useState<ChatSessionSummary[]>([]);

  useEffect(() => {
    if (!open) return;
    setQuery('');
    void api<{ sessions: ChatSessionSummary[] }>('/api/chat/sessions')
      .then((result) => setSessions(result.sessions))
      .catch(() => setSessions([]));
  }, [open]);

  const actions = useMemo(() => {
    const items = [
      { id: 'new', label: 'Новый чат', hint: 'Ctrl+Shift+O', run: () => { window.dispatchEvent(new CustomEvent('mh-new-chat')); navigate('/chat'); } },
      { id: 'code', label: 'Режим кода', hint: '', run: () => navigate('/code') },
      { id: 'settings', label: 'Настройки', hint: '', run: () => navigate('/settings') },
      { id: 'theme', label: resolvedTheme === 'dark' ? 'Светлая тема' : 'Тёмная тема', hint: '', run: () => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark') },
    ];
    const term = query.trim().toLowerCase();
    const filtered = term ? items.filter((item) => item.label.toLowerCase().includes(term)) : items;
    const chats = sessions
      .filter((session) => !term || session.title.toLowerCase().includes(term) || session.lastSnippet.toLowerCase().includes(term))
      .slice(0, 6)
      .map((session) => ({
        id: session.id,
        label: session.title,
        hint: 'диалог',
        run: () => navigate(`/chat/${session.id}`),
      }));
    return [...filtered, ...chats];
  }, [navigate, query, resolvedTheme, sessions, setTheme]);

  if (!open) return null;

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="palette" role="dialog" aria-label="Команды" onMouseDown={(event) => event.stopPropagation()}>
        <input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Поиск команд и диалогов"
          aria-label="Поиск команд и диалогов"
          onKeyDown={(event) => {
            if (event.key === 'Escape') onClose();
            if (event.key === 'Enter' && actions[0]) {
              actions[0].run();
              onClose();
            }
          }}
        />
        <div className="palette-list">
          {actions.length === 0 && <p className="muted">Ничего не нашлось</p>}
          {actions.map((action) => (
            <button
              key={action.id}
              type="button"
              onClick={() => {
                action.run();
                onClose();
              }}
            >
              <span>{action.label}</span>
              {action.hint && <small>{action.hint}</small>}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
