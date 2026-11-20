import { useEffect, useRef, useState } from 'react';
import { ArrowUp, SlidersHorizontal, Square } from 'lucide-react';
import { Link } from 'react-router-dom';

export function Composer({
  value,
  onChange,
  onSend,
  onStop,
  busy,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onStop: () => void;
  busy: boolean;
  placeholder: string;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    const area = ref.current;
    if (!area) return;
    area.style.height = '0px';
    area.style.height = `${Math.min(220, Math.max(52, area.scrollHeight))}px`;
  }, [value]);

  const send = () => {
    if (!busy && value.trim()) onSend();
  };

  return (
    <div className={`composer ${focused ? 'composer--focused' : ''}`}>
      <textarea
        ref={ref}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            send();
          }
        }}
        placeholder={placeholder}
        rows={1}
        aria-label="Сообщение"
      />
      <div className="composer-bar">
        <Link to="/settings" className="composer-style-link" title="Настроить стиль общения">
          <SlidersHorizontal size={14} />
          стиль и модели
        </Link>
        <div className="composer-actions">
          <span className="composer-hint">Enter — отправить · Shift+Enter — перенос</span>
          {busy ? (
            <button className="send-button send-button--stop" onClick={onStop} aria-label="Остановить генерацию">
              <Square size={14} fill="currentColor" />
              <span>стоп</span>
            </button>
          ) : (
            <button className="send-button" onClick={send} disabled={!value.trim()} aria-label="Отправить сообщение">
              <ArrowUp size={17} strokeWidth={2.4} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
