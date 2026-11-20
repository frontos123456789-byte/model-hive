export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code = 'ERROR') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

interface ErrorBody {
  error?: { message?: string; code?: string };
  message?: string;
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json');
  headers.set('accept', 'application/json');
  const response = await fetch(path, {
    ...init,
    headers,
    credentials: 'same-origin',
  });
  const contentType = response.headers.get('content-type') ?? '';
  if (!response.ok) {
    let body: ErrorBody | null = null;
    try {
      body = (await response.json()) as ErrorBody;
    } catch {
      // Non-JSON error.
    }
    throw new ApiError(
      body?.error?.message ?? body?.message ?? `HTTP ${response.status}`,
      response.status,
      body?.error?.code ?? 'HTTP_ERROR',
    );
  }
  if (response.status === 204) return undefined as T;
  if (!contentType.includes('application/json')) return (await response.text()) as T;
  return (await response.json()) as T;
}

export function jsonBody(value: unknown): string {
  return JSON.stringify(value);
}

export function post<T>(path: string, body: unknown = {}, method = 'POST'): Promise<T> {
  return api<T>(path, { method, body: body === undefined ? undefined : jsonBody(body) });
}

export async function uploadFile(projectId: string, branchId: string, path: string, content: string): Promise<void> {
  await api(`/api/code/projects/${projectId}/branches/${branchId}/files`, {
    method: 'PUT',
    body: jsonBody({ path, content }),
  });
}

export function formatDate(input: string): string {
  const date = new Date(input);
  const now = Date.now();
  const diff = now - date.getTime();
  if (diff < 60_000) return 'только что';
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} мин назад`;
  if (diff < 86_400_000) return date.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  return date.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' });
}

export function timeOnly(input: string): string {
  return new Date(input).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function compactNumber(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}m`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}k`;
  return String(value);
}
