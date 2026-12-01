import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { Modal } from './Modal';
import { CommandPalette } from './CommandPalette';

const SHORTCUTS = [
  ['Ctrl/Cmd+K', 'Поиск команд и диалогов'],
  ['/', 'Фокус на поле сообщения'],
  ['Ctrl/Cmd+Shift+O', 'Новый чат'],
  ['Ctrl/Cmd+N', 'Новый чат'],
  ['Enter', 'Отправить сообщение'],
  ['Shift+Enter', 'Новая строка'],
  ['?', 'Эта шпаргалка'],
  ['Esc', 'Закрыть меню или панель'],
];

function typingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

export function Shortcuts() {
  const navigate = useNavigate();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [palette, setPalette] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      const meta = event.metaKey || event.ctrlKey;
      if (meta && event.shiftKey && key === 'o') {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent('mh-new-chat'));
        if (location.pathname !== '/chat') navigate('/chat');
        return;
      }
      if (meta && key === 'n' && !event.shiftKey) {
        event.preventDefault();
        window.dispatchEvent(new CustomEvent('mh-new-chat'));
        if (location.pathname !== '/chat') navigate('/chat');
        return;
      }
      if (meta && key === 'k') {
        event.preventDefault();
        setPalette(true);
        return;
      }
      if (event.key === 'Escape') setPalette(false);
      if (typingTarget(event.target) || event.altKey || meta) return;
      if (event.key === '/') {
        event.preventDefault();
        if (!location.pathname.startsWith('/chat')) navigate('/chat');
        window.setTimeout(() => window.dispatchEvent(new CustomEvent('mh-focus-composer')), 30);
        return;
      }
      if (event.key === '?' || (event.shiftKey && event.key === '/')) {
        event.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [location.pathname, navigate]);

  return (
    <>
    <CommandPalette open={palette} onClose={() => setPalette(false)} />
    <Modal open={open} onClose={() => setOpen(false)} title="Горячие клавиши" subtitle="Работают на чате и в остальном приложении.">
      <ul className="shortcut-list">
        {SHORTCUTS.map(([keys, label]) => (
          <li key={keys}>
            <kbd>{keys}</kbd>
            <span>{label}</span>
          </li>
        ))}
      </ul>
    </Modal>
    </>
  );
}
