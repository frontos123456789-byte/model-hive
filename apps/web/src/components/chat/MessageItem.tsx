import { AlertTriangle, Check, Copy, OctagonAlert, Pencil, RefreshCw, UserRound } from 'lucide-react';
import { useState } from 'react';
import type { AgentStepView, ChatMessage, ChatStreamState, ModelPublic } from '../../types';
import { ModelBadge } from '../ModelBadge';
import { Markdown } from '../Markdown';
import { safeHref } from '../../lib/safeHref';
import { ActivityTimeline, OpenChips, PlanList, plainPreview } from './OrchestraView';

function copyText(text: string) {
  void navigator.clipboard.writeText(text).catch(() => undefined);
}

function ToolSteps({ steps }: { steps: AgentStepView[] }) {
  if (steps.length === 0) return null;
  const live = steps.some((step) => step.ok === undefined);
  return (
    <div className="tool-steps">
      <details className={`tool-step ${live ? 'tool-step--live' : 'tool-step--ok'}`} open={live}>
        <summary>
          <span className="tool-step-mark" aria-hidden="true" />
          <span className="tool-step-summary">{live ? 'Думает' : `Шаги · ${steps.length}`}</span>
        </summary>
        {steps.map((step) => {
          const href = safeHref(step.href);
          return (
            <p key={step.id}>
              {step.summary}
              {step.preview ? ` — ${plainPreview(step.preview)}` : ''}
              {href && (
                <>
                  {' '}
                  <a href={href} target="_blank" rel="noreferrer">
                    {href.replace(/^https?:\/\//, '').slice(0, 48)}
                  </a>
                </>
              )}
            </p>
          );
        })}
      </details>
    </div>
  );
}

export function MessageItem({
  message,
  models,
  onEdit,
  onRegenerate,
  onRetry,
  onOpenSources,
  onOpenArtifact,
}: {
  message: ChatMessage;
  models: ModelPublic[];
  onEdit?: (content: string) => void;
  onRegenerate?: () => void;
  onRetry?: () => void;
  onOpenSources?: () => void;
  onOpenArtifact?: () => void;
}) {
  const [copied, setCopied] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(message.content);
  if (message.role === 'user') {
    return (
      <article className="message message--user">
        {editing ? (
          <form
            className="message-edit"
            onSubmit={(event) => {
              event.preventDefault();
              const next = draft.trim();
              if (!next || !onEdit) return;
              setEditing(false);
              onEdit(next);
            }}
          >
            <textarea value={draft} onChange={(event) => setDraft(event.target.value)} aria-label="Новый текст сообщения" rows={3} />
            <div className="message-edit-actions">
              <button type="button" className="btn btn--ghost btn--small" onClick={() => { setDraft(message.content); setEditing(false); }}>
                Отмена
              </button>
              <button type="submit" className="btn btn--accent btn--small" disabled={!draft.trim()}>
                Отправить
              </button>
            </div>
          </form>
        ) : (
          <div className="message-user-bubble">{message.content}</div>
        )}
        <div className="message-user-side">
          {onEdit && !editing && (
            <button className="message-action" type="button" onClick={() => { setDraft(message.content); setEditing(true); }} aria-label="Изменить и отправить снова">
              <Pencil size={13} />
            </button>
          )}
          <span className="message-user-avatar"><UserRound size={14} /></span>
        </div>
      </article>
    );
  }
  const model = models.find((entry) => entry.id === message.modelId);
  return (
    <article className="message message--assistant">
      <div className="assistant-avatar">
        <HiveGlyph />
      </div>
      <div className="assistant-body">
        <div className="assistant-head">
          {message.modelLabel ? (
            <ModelBadge
              label={message.modelLabel}
              color={model?.color ?? '#c0482a'}
              task={message.route?.task}
              switches={message.route?.switches}
              demo={model?.demo}
              compact
            />
          ) : (
            <span className="assistant-label">ModelHive</span>
          )}
          {message.stopped && <span className="message-flag"><OctagonAlert size={12} /> остановлено</span>}
          <div className="message-actions">
            {message.error && onRetry && (
              <button className="message-action" type="button" onClick={onRetry} aria-label="Повторить">
                <RefreshCw size={13} />
                <span>Повторить</span>
              </button>
            )}
            {!message.error && onRegenerate && (
              <button className="message-action" type="button" onClick={onRegenerate} aria-label="Сгенерировать ещё раз">
                <RefreshCw size={13} />
                <span>Ещё раз</span>
              </button>
            )}
            <button
              className="message-copy"
              onClick={() => {
                copyText(message.content);
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1_400);
              }}
              aria-label="Копировать ответ"
            >
              {copied ? <Check size={13} /> : <Copy size={13} />}
            </button>
          </div>
        </div>
        {message.error && (
          <div className="message-error">
            <AlertTriangle size={14} />
            <span>{message.error}</span>
          </div>
        )}
        {message.orchestra && <PlanList steps={message.orchestra.steps} reason={message.orchestra.reason} />}
        {message.agent && <ToolSteps steps={message.agent.steps} />}
        {message.content ? <Markdown content={message.content} /> : !message.error && <p className="muted">Пустой ответ.</p>}
        <OpenChips
          sourceCount={message.agent?.sources.length ?? 0}
          hasArtifact={Boolean(message.orchestra?.artifacts?.length)}
          onSources={() => onOpenSources?.()}
          onArtifact={() => onOpenArtifact?.()}
        />
        {message.stopped && message.content && <p className="message-stopped-note">Генерация остановлена — сохранён фрагмент.</p>}
      </div>
    </article>
  );
}

export function StreamingMessage({
  stream,
  models,
  onOpenSources,
  onOpenArtifact,
}: {
  stream: ChatStreamState;
  models: ModelPublic[];
  onOpenSources?: () => void;
  onOpenArtifact?: () => void;
}) {
  const model = stream.model ? models.find((entry) => entry.id === stream.model?.id) : undefined;
  return (
    <article className="message message--assistant message--streaming">
      <div className="assistant-avatar assistant-avatar--live">
        <HiveGlyph />
        <span className="avatar-pulse" />
      </div>
      <div className="assistant-body">
        <div className="assistant-head">
          {stream.model ? (
            <ModelBadge
              label={stream.model.label}
              color={stream.model.color}
              task={stream.task}
              switches={stream.warnings.length}
              demo={stream.model.demo}
              compact
            />
          ) : (
            <span className="assistant-label assistant-label--thinking">
              <span className="thinking-dots"><i /><i /><i /></span>
              выбирает модель
            </span>
          )}
          {stream.task && <span className="route-reason">маршрут: {stream.task}</span>}
        </div>

        {stream.warnings.length > 0 && (
          <div className="stream-warning">
            <AlertTriangle size={13} />
            <span>
              {stream.warnings.at(-1)?.modelLabel}: лимит или сбой — переключение без остановки ответа
            </span>
          </div>
        )}

        <PlanList steps={stream.plan} reason={stream.planReason} open={!stream.done} />
        <ActivityTimeline workers={stream.workers} open={!stream.done} />
        <ToolSteps steps={stream.steps} />
        {stream.content ? (
          <>
            <Markdown content={stream.content} />
            {!stream.done && !stream.error && <span className="stream-caret" aria-hidden="true" />}
          </>
        ) : !stream.error && !stream.done && stream.steps.length === 0 ? (
          <div className="thinking-block">
            <span className="wave" />
            <span>{stream.task === 'code' ? 'готовит код' : 'формирует ответ'}</span>
            <small>{stream.confidence ? `уверенность ${Math.round(stream.confidence * 100)}%` : 'классификация < 5 мс'}</small>
          </div>
        ) : null}
        <OpenChips
          sourceCount={stream.sources.length}
          hasArtifact={stream.artifacts.length > 0}
          onSources={() => onOpenSources?.()}
          onArtifact={() => onOpenArtifact?.()}
        />

        {stream.error && (
          <div className="message-error">
            <AlertTriangle size={14} />
            <span>{stream.error}</span>
          </div>
        )}
        {stream.usage?.outputTokens ? (
          <div className="usage-line">
            <span>{stream.usage.outputTokens} выходных токенов</span>
            {stream.usage.inputTokens ? <span>{stream.usage.inputTokens} входных</span> : null}
          </div>
        ) : null}
      </div>
    </article>
  );
}

function HiveGlyph() {
  return (
    <svg width="16" height="17" viewBox="0 0 20 22" aria-hidden="true">
      <path d="M10 1.5 18 6v10l-8 4.5L2 16V6Z" fill="currentColor" opacity=".18" />
      <path d="M10 6 14.5 8.5v5L10 16l-4.5-2.5v-5Z" fill="currentColor" />
    </svg>
  );
}
