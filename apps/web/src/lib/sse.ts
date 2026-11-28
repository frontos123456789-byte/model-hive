export interface SseEvent {
  event: string;
  data: unknown;
  id?: string;
}

function parseBlock(block: string): SseEvent | null {
  const lines = block.split('\n');
  let event = 'message';
  let id: string | undefined;
  const data: string[] = [];
  for (const line of lines) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('id:')) id = line.slice(3).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
  }
  if (data.length === 0) return null;
  const raw = data.join('\n');
  try {
    return { event, data: JSON.parse(raw) as unknown, id };
  } catch {
    return { event, data: raw, id };
  }
}

export async function consumeSse(
  response: Response,
  onEvent: (event: SseEvent) => void,
  signal?: AbortSignal,
): Promise<void> {
  if (!response.body) throw new Error('Поток недоступен');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');
      let boundary = buffer.indexOf('\n\n');
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const parsed = parseBlock(block);
        if (parsed) onEvent(parsed);
        boundary = buffer.indexOf('\n\n');
      }
    }
  } finally {
    reader.releaseLock();
  }
}

export interface ChatRequestOptions {
  temperature?: number;
  preference?: 'auto' | 'fast' | 'smart' | 'code';
  modelId?: string | null;
  personaId?: string | null;
  agent?: boolean;
}

function chatPayload(content: string, options?: ChatRequestOptions): string {
  return JSON.stringify({
    content,
    temperature: options?.temperature,
    preference: options?.modelId ? undefined : options?.preference,
    modelId: options?.modelId || undefined,
    personaId: options?.personaId ?? null,
    agent: options?.agent,
  });
}

async function readChatStream(
  response: Response,
  signal: AbortSignal,
  onEvent: (event: SseEvent) => void,
): Promise<void> {
  if (!response.ok) {
    let message = `Не удалось начать ответ (${response.status})`;
    try {
      const body = (await response.json()) as { error?: { message?: string } };
      message = body.error?.message ?? message;
    } catch {
      // Ignore.
    }
    throw new Error(message);
  }
  await consumeSse(response, onEvent, signal);
}

export async function streamChat(
  sessionId: string,
  content: string,
  signal: AbortSignal,
  onEvent: (event: SseEvent) => void,
  options?: ChatRequestOptions,
): Promise<void> {
  const response = await fetch(`/api/chat/sessions/${sessionId}/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: chatPayload(content, options),
    signal,
    credentials: 'same-origin',
  });
  await readChatStream(response, signal, onEvent);
}

export async function streamRegenerate(
  sessionId: string,
  signal: AbortSignal,
  onEvent: (event: SseEvent) => void,
): Promise<void> {
  const response = await fetch(`/api/chat/sessions/${sessionId}/regenerate`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: '{}',
    signal,
    credentials: 'same-origin',
  });
  await readChatStream(response, signal, onEvent);
}

export async function steerChat(sessionId: string, instruction: string): Promise<void> {
  const response = await fetch(`/api/chat/sessions/${sessionId}/steer`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ instruction }),
    credentials: 'same-origin',
  });
  if (!response.ok) throw new Error('Не удалось отправить уточнение');
}

export async function streamEdit(
  sessionId: string,
  messageId: string,
  content: string,
  signal: AbortSignal,
  onEvent: (event: SseEvent) => void,
  options?: ChatRequestOptions,
): Promise<void> {
  const response = await fetch(`/api/chat/sessions/${sessionId}/messages/${messageId}/edit`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
    body: chatPayload(content, options),
    signal,
    credentials: 'same-origin',
  });
  await readChatStream(response, signal, onEvent);
}

export async function connectProjectEvents(
  projectId: string,
  signal: AbortSignal,
  onEvent: (event: SseEvent) => void,
): Promise<void> {
  const response = await fetch(`/api/code/projects/${projectId}/events`, {
    headers: { accept: 'text/event-stream' },
    signal,
    credentials: 'same-origin',
  });
  if (!response.ok) throw new Error(`Live-канал недоступен (${response.status})`);
  await consumeSse(response, onEvent, signal);
}
