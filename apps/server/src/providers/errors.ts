export class ProviderError extends Error {
  readonly status: number;
  readonly retryAfterMs: number | null;
  readonly code: string;
  readonly retryable: boolean;
  readonly detail: string;

  constructor(options: {
    message: string;
    status: number;
    code?: string;
    retryAfterMs?: number | null;
    retryable?: boolean;
    detail?: string;
  }) {
    super(options.message);
    this.name = 'ProviderError';
    this.status = options.status;
    this.code = options.code ?? `HTTP_${options.status}`;
    this.retryAfterMs = options.retryAfterMs ?? null;
    this.retryable = options.retryable ?? true;
    this.detail = options.detail ?? '';
  }
}

export class StreamInterruptedError extends ProviderError {
  constructor(message = 'Поток провайдера оборвался') {
    super({ message, status: 502, code: 'STREAM_INTERRUPTED' });
    this.name = 'StreamInterruptedError';
  }
}

/** Statuses that usually clear on their own: worth retrying the same model after a pause. */
export function isTransientStatus(status: number): boolean {
  return status === 429 || status === 503 || status === 502 || status === 504 || status === 408 || status === 529;
}

interface ParsedProviderBody {
  message: string;
  code: string;
}

/**
 * Pulls the real reason out of a provider error body. Handles the OpenAI
 * shape ({error:{message,code,type}}), Google's ({error:{status:"UNAVAILABLE"}},
 * sometimes wrapped in an array) and OpenRouter's upstream payload in
 * error.metadata.raw.
 */
export function parseProviderErrorBody(raw: string): ParsedProviderBody {
  const text = raw.trim();
  if (!text) return { message: '', code: '' };
  try {
    let parsed = JSON.parse(text) as unknown;
    if (Array.isArray(parsed)) parsed = parsed[0];
    const error = (parsed as { error?: unknown })?.error ?? parsed;
    if (typeof error === 'string') return { message: error, code: '' };
    const record = (error ?? {}) as Record<string, unknown>;
    let message = typeof record.message === 'string' ? record.message : '';
    const code = String(record.status ?? record.code ?? record.type ?? '');
    const metadata = record.metadata as { raw?: unknown } | undefined;
    if (metadata && typeof metadata.raw === 'string') {
      const upstream = parseProviderErrorBody(metadata.raw);
      if (upstream.message) message = upstream.message;
      if (upstream.code) return { message, code: upstream.code };
    }
    return { message, code };
  } catch {
    return { message: text.replace(/\s+/g, ' ').slice(0, 240), code: '' };
  }
}

/** A short Russian explanation a person can act on, with the provider's own reason kept in brackets. */
export function humanizeProviderError(status: number, raw: string, label: string): { message: string; code: string } {
  const { message: detail, code } = parseProviderErrorBody(raw);
  const upper = code.toUpperCase();
  let human: string;
  if (status === 429 || upper.includes('RESOURCE_EXHAUSTED') || upper === 'RATE_LIMIT_EXCEEDED') {
    human = 'слишком много запросов или исчерпан лимит, повторите чуть позже';
  } else if (status === 503 || upper === 'UNAVAILABLE' || upper.includes('OVERLOADED') || status === 529) {
    human = 'модель временно перегружена (503 UNAVAILABLE)';
  } else if (status === 401 || upper === 'UNAUTHENTICATED') {
    human = 'ключ API не принят: проверьте ключ провайдера';
  } else if (status === 403 || upper === 'PERMISSION_DENIED') {
    human = 'нет доступа к этой модели для текущего ключа';
  } else if (status === 402) {
    human = 'у провайдера закончился баланс или нужна оплата';
  } else if (status === 404 || upper === 'NOT_FOUND') {
    human = 'модель не найдена у провайдера (возможно, её убрали)';
  } else if (status === 400 || upper === 'INVALID_ARGUMENT') {
    human = 'провайдер отклонил запрос';
  } else if (status === 408 || status === 504 || upper === 'DEADLINE_EXCEEDED') {
    human = 'провайдер не ответил вовремя';
  } else if (status >= 500) {
    human = 'ошибка на стороне провайдера';
  } else {
    human = `ошибка HTTP ${status}`;
  }
  const extra = detail && !human.includes(detail) ? ` (${detail.slice(0, 160)})` : '';
  return { message: `${label}: ${human}${extra}`, code: code || `HTTP_${status}` };
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && (error.name === 'AbortError' || error.message.includes('aborted')))
  );
}

export function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return null;
}
