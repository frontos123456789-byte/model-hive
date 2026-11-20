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
