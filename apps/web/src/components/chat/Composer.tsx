import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, ChevronDown, Plus, Square } from 'lucide-react';
import type { ModelPreference, ModelPublic, Persona } from '../../types';

export const QUICK_PROMPTS = [
  { id: 'translate', name: 'перевести', hint: 'сохранить смысл и тон', insert: 'Переведи на русский, сохрани смысл и тон:\n' },
  { id: 'explain', name: 'объяснить', hint: 'простыми словами', insert: 'Объясни простыми словами:\n' },
  { id: 'fix', name: 'исправить код', hint: 'найти ошибки и поправить', insert: 'Найди ошибки и исправь код. Кратко объясни, что было не так:\n' },
  { id: 'short', name: 'кратко', hint: 'несколько пунктов', insert: 'Ответь кратко, в нескольких пунктах:\n' },
] as const;

export interface ComposerRouting {
  mode: ModelPreference | 'model';
  modelId: string | null;
  temperature: number;
  personaId: string | null;
  agent: boolean;
}

export function Composer({
  value,
  onChange,
  onSend,
  onSteer,
  onStop,
  busy,
  placeholder,
  models,
  routing,
  onRoutingChange,
  personas,
  agentAvailable,
  modelsLoading = false,
}: {
  value: string;
  onChange: (value: string) => void;
  onSend: () => void;
  onSteer?: () => void;
  onStop: () => void;
  busy: boolean;
  placeholder: string;
  models: ModelPublic[];
  routing: ComposerRouting;
  onRoutingChange: (routing: ComposerRouting) => void;
  personas: Persona[];
  agentAvailable: boolean;
  modelsLoading?: boolean;
}) {
  const ref = useRef<HTMLTextAreaElement>(null);
  const pickerRef = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [modelQuery, setModelQuery] = useState('');
  const [menuIndex, setMenuIndex] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);

  const commandQuery = value.startsWith('/') && !value.includes('\n') ? value.slice(1).trim().toLowerCase() : null;
  const commands = useMemo(() => {
    if (commandQuery === null) return [];
    const prompts = QUICK_PROMPTS.filter((item) => item.name.includes(commandQuery)).map((item) => ({
      kind: 'prompt' as const,
      id: item.id,
      name: item.name,
      hint: item.hint,
      insert: item.insert,
    }));
    const people = personas
      .filter((persona) => persona.name.toLowerCase().includes(commandQuery))
      .map((persona) => ({
        kind: 'persona' as const,
        id: persona.id,
        name: persona.name,
        hint: 'персона',
        insert: '',
      }));
    return [...prompts, ...people];
  }, [commandQuery, personas]);

  useEffect(() => {
    setMenuIndex(0);
  }, [commandQuery, commands.length]);

  useEffect(() => {
    const area = ref.current;
    if (!area) return;
    area.style.height = '0px';
    area.style.height = `${Math.min(220, Math.max(52, area.scrollHeight))}px`;
  }, [value]);

  useEffect(() => {
    const focus = () => {
      ref.current?.focus();
    };
    window.addEventListener('mh-focus-composer', focus);
    return () => window.removeEventListener('mh-focus-composer', focus);
  }, []);

  useEffect(() => {
    if (!pickerOpen) return;
    const onPointer = (event: MouseEvent) => {
      if (!pickerRef.current?.contains(event.target as Node)) setPickerOpen(false);
    };
    window.addEventListener('mousedown', onPointer);
    return () => window.removeEventListener('mousedown', onPointer);
  }, [pickerOpen]);

  const send = () => {
    if (!busy && value.trim() && commandQuery === null) onSend();
  };

  const applyCommand = (index: number) => {
    const command = commands[index];
    if (!command) return;
    if (command.kind === 'persona') {
      onRoutingChange({ ...routing, personaId: command.id });
      onChange('');
      return;
    }
    onChange(command.insert);
    ref.current?.focus();
  };

  const selectedModel = models.find((model) => model.id === routing.modelId);
  const persona = personas.find((item) => item.id === routing.personaId);
  const modeLabel =
    routing.mode === 'model' && selectedModel
      ? selectedModel.label.replace(/^Demo · /, '')
      : routing.mode === 'fast'
        ? 'Быстрая'
        : routing.mode === 'smart'
          ? 'Умная'
          : routing.mode === 'code'
            ? 'Код'
            : 'Авто';

  const readyModels = models.filter((model) => model.providerConfigured);
  const visibleModels = readyModels.filter((model) => {
    const query = modelQuery.trim().toLowerCase();
    if (!query) return true;
    return model.label.toLowerCase().includes(query) || model.provider.toLowerCase().includes(query);
  });
  const grouped = visibleModels.reduce<Record<string, ModelPublic[]>>((acc, model) => {
    const key = model.provider;
    acc[key] = [...(acc[key] ?? []), model];
    return acc;
  }, {});
  const providerLabel: Record<string, string> = {
    openrouter: 'OpenRouter',
    groq: 'Groq',
    cerebras: 'Cerebras',
    google: 'Google',
    mock: 'Локальные',
  };

  return (
    <div className={`composer ${focused ? 'composer--focused' : ''}`}>
      {commands.length > 0 && (
        <div className="command-menu" role="listbox" aria-label="Команды">
          {commands.map((command, index) => (
            <button
              key={`${command.kind}-${command.id}`}
              type="button"
              role="option"
              aria-selected={index === menuIndex}
              className={`command-item ${index === menuIndex ? 'command-item--active' : ''}`}
              onMouseDown={(event) => {
                event.preventDefault();
                applyCommand(index);
              }}
            >
              <span>/{command.name}</span>
              <small>{command.hint}</small>
            </button>
          ))}
        </div>
      )}
      {persona && (
        <div className="persona-chip">
          <span>Персона: {persona.name}</span>
          <button type="button" onClick={() => onRoutingChange({ ...routing, personaId: null })} aria-label="Убрать персону">
            ×
          </button>
        </div>
      )}
      <textarea
        ref={ref}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onKeyDown={(event) => {
          if (commands.length > 0) {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              setMenuIndex((current) => (current + 1) % commands.length);
              return;
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault();
              setMenuIndex((current) => (current - 1 + commands.length) % commands.length);
              return;
            }
            if (event.key === 'Escape') {
              event.preventDefault();
              onChange('');
              return;
            }
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault();
              applyCommand(menuIndex);
              return;
            }
          }
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            if (busy) onSteer?.();
            else send();
          }
        }}
        placeholder={busy ? 'Уточнить по ходу…' : placeholder}
        rows={1}
        aria-label="Сообщение"
      />
      <div className="composer-bar">
        <input
          ref={fileRef}
          type="file"
          hidden
          accept=".txt,.md,.json,.ts,.tsx,.js,.css,.html,.py,.csv,text/plain"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (!file) return;
            void file.text().then((text) => {
              const clipped = text.slice(0, 20_000);
              onChange(`${value}${value ? '\n' : ''}${clipped}`);
            });
          }}
        />
        <button type="button" className="icon-button" aria-label="Прикрепить текст" title="Прикрепить текст" onClick={() => fileRef.current?.click()}>
          <Plus size={16} strokeWidth={1.75} />
        </button>
        <div className="model-picker" ref={pickerRef}>
          <button
            type="button"
            className="model-picker-button"
            aria-expanded={pickerOpen}
            aria-haspopup="dialog"
            title="Модель"
            onClick={() => setPickerOpen((open) => !open)}
          >
            <span>{modeLabel}</span>
            <ChevronDown size={16} strokeWidth={1.75} />
          </button>
          {pickerOpen && (
            <div className="model-picker-popover" role="dialog" aria-label="Выбор модели">
              <input
                value={modelQuery}
                onChange={(event) => setModelQuery(event.target.value)}
                placeholder="Найти модель"
                aria-label="Найти модель"
              />
              <p className="picker-note">Авто — оркестратор сам выбирает модели и сколько их будет.</p>
              <div className="model-picker-modes">
                {(
                  [
                    ['auto', 'Авто'],
                    ['fast', 'Быстрая'],
                    ['smart', 'Умная'],
                    ['code', 'Код'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    className={routing.mode === mode && !routing.modelId ? 'active' : ''}
                    onClick={() => {
                      onRoutingChange({ ...routing, mode, modelId: null });
                      setPickerOpen(false);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="model-picker-list">
                {modelsLoading && [0, 1, 2, 3].map((item) => <span key={item} className="skeleton model-skeleton" />)}
                {!modelsLoading && visibleModels.length === 0 && <span className="muted">Ничего не нашлось</span>}
                {Object.entries(grouped).map(([provider, list]) => (
                  <div key={provider} className="model-group">
                    <p>{providerLabel[provider] ?? provider}</p>
                    {list.map((model) => (
                      <button
                        key={model.id}
                        type="button"
                        className={routing.modelId === model.id ? 'active' : ''}
                        disabled={model.health === 'unconfigured' || model.health === 'disabled'}
                        onClick={() => {
                          onRoutingChange({ ...routing, mode: 'model', modelId: model.id });
                          setPickerOpen(false);
                        }}
                      >
                        <span>{model.label.replace(/^Demo · /, '')}</span>
                        <small>
                          {model.speed >= 0.75 ? 'быстрая' : model.tags.includes('reasoning') ? 'умная' : model.tags.includes('code') ? 'код' : 'чат'}
                          {model.tools ? ' · агент' : ''}
                          {model.health === 'cooling' ? ' · пауза' : ''}
                        </small>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
              <label className="temperature-slider">
                <span>Температура {routing.temperature.toFixed(1)}</span>
                <input
                  type="range"
                  min={0}
                  max={1.5}
                  step={0.1}
                  value={routing.temperature}
                  aria-label="Температура"
                  onChange={(event) => onRoutingChange({ ...routing, temperature: Number(event.target.value) })}
                />
              </label>
            </div>
          )}
        </div>
        <label className="switch" title={agentAvailable ? 'Агент сам вызывает инструменты' : 'У выбранной модели нет инструментов'}>
          <input
            type="checkbox"
            checked={routing.agent && agentAvailable}
            disabled={!agentAvailable}
            onChange={() => onRoutingChange({ ...routing, agent: !routing.agent })}
          />
          Агент
        </label>
        <div className="composer-actions">
          {busy ? (
            <button className="send-button send-button--stop" onClick={onStop} aria-label="Остановить генерацию" title="Остановить">
              <Square size={14} fill="currentColor" />
            </button>
          ) : (
            <button className="send-button" onClick={send} disabled={!value.trim()} aria-label="Отправить сообщение" title="Отправить (Enter)">
              <ArrowUp size={16} strokeWidth={1.75} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
