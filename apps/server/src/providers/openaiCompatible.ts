import type { LlmMessage, ProviderId, ProviderStreamEvent } from '../types.js';
import { ProviderError, StreamInterruptedError, isAbortError, parseRetryAfter } from './errors.js';
import type { LlmRequest, ModelProvider } from './types.js';

interface CompatibleProviderOptions {
  id: ProviderId;
  label: string;
  apiKey: string;
  baseUrl: string;
  extraHeaders?: Record<string, string>;
  requestTimeoutMs?: number;
  ttftTimeoutMs?: number;
}

function toOpenAiMessage(message: LlmMessage): Record<string, unknown> {
  if (message.role === 'tool') {
    return { role: 'tool', tool_call_id: message.toolCallId, content: message.content };
  }
  if (message.role === 'assistant' && message.toolCalls && message.toolCalls.length > 0) {
    return {
      role: 'assistant',
      content: message.content || null,
      tool_calls: message.toolCalls.map((call) => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: call.arguments },
        ...(call.extra ? { extra_content: call.extra } : {}),
      })),
    };
  }
  return { role: message.role, content: message.content };
}

/** Gemini's function declarations accept only an OpenAPI subset; drop keys it may reject. */
export function stripForGemini(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stripForGemini);
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value as Record<string, unknown>)) {
    if (key === 'additionalProperties' || key === '$schema') continue;
    out[key] = stripForGemini(inner);
  }
  return out;
}

interface OpenAiChunk {
  choices?: Array<{
    delta?: {
      content?: string | Array<{ type?: string; text?: string }>;
      reasoning?: string;
      reasoning_content?: string;
      tool_calls?: Array<{
        index?: number;
        id?: string;
        function?: { name?: string; arguments?: string };
        extra_content?: Record<string, unknown>;
      }>;
    };
    finish_reason?: string | null;
    message?: { content?: string };
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
  error?: { message?: string; code?: string | number; type?: string };
}

/**
 * One adapter covers every provider exposing the OpenAI chat-completions
 * contract. Provider-specific quirks stay in the small configuration object.
 */
export class OpenAiCompatibleProvider implements ModelProvider {
  readonly id: ProviderId;
  readonly label: string;
  readonly configured: boolean;
  private readonly apiKey: string;
  private readonly baseUrl: string;
  private readonly extraHeaders: Record<string, string>;
  private readonly requestTimeoutMs: number;
  private readonly ttftTimeoutMs: number;

  constructor(options: CompatibleProviderOptions) {
    this.id = options.id;
    this.label = options.label;
    this.apiKey = options.apiKey;
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.extraHeaders = options.extraHeaders ?? {};
    this.configured = Boolean(this.apiKey);
    this.requestTimeoutMs = options.requestTimeoutMs ?? 120_000;
    this.ttftTimeoutMs = options.ttftTimeoutMs ?? 30_000;
  }

  async *stream(request: LlmRequest): AsyncGenerator<ProviderStreamEvent> {
    if (!this.configured) {
      throw new ProviderError({
        message: `${this.label}: API-ключ не настроен`,
        status: 503,
        code: 'PROVIDER_NOT_CONFIGURED',
        retryable: false,
      });
    }

    const controller = new AbortController();
    let timeoutKind: 'ttft' | 'total' | null = null;
    const abortFromCaller = () => controller.abort();
    if (request.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    request.signal.addEventListener('abort', abortFromCaller, { once: true });

    const totalTimer = setTimeout(() => {
      timeoutKind = 'total';
      controller.abort();
    }, this.requestTimeoutMs);
    let ttftTimer: NodeJS.Timeout | undefined = setTimeout(() => {
      timeoutKind = 'ttft';
      controller.abort();
    }, this.ttftTimeoutMs);

    const clearTtft = () => {
      if (ttftTimer) {
        clearTimeout(ttftTimer);
        ttftTimer = undefined;
      }
    };

    try {
      const response = await fetch(`${this.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${this.apiKey}`,
          ...this.extraHeaders,
        },
        body: JSON.stringify({
          model: request.model.upstreamModel,
          messages: request.messages.map(toOpenAiMessage),
          stream: true,
          temperature: request.temperature,
          max_tokens: Math.min(request.maxTokens, request.model.maxOutput),
          ...(request.tools && request.tools.length > 0
            ? { tools: this.id === 'google' ? stripForGemini(request.tools) : request.tools, tool_choice: 'auto' }
            : {}),
        }),
        signal: controller.signal,
      });

      if (!response.ok) {
        const raw = (await response.text().catch(() => '')).slice(0, 1_500);
        let providerMessage = '';
        let providerCode: string | undefined;
        try {
          // Google answers with an array: [{ "error": { ... } }].
          const json = JSON.parse(raw) as unknown;
          const parsed = (Array.isArray(json) ? json[0] : json) as {
            error?: { message?: string; code?: string | number; type?: string; status?: string };
          } | null;
          providerMessage = parsed?.error?.message ?? '';
          providerCode = parsed?.error?.status ?? parsed?.error?.code?.toString() ?? parsed?.error?.type;
          if (!providerMessage) providerMessage = raw.replace(/s+/g, ' ').slice(0, 240);
        } catch {
          providerMessage = raw.replace(/\s+/g, ' ').slice(0, 240);
        }
        const retryAfterMs = parseRetryAfter(response.headers.get('retry-after'));
        throw new ProviderError({
          message: `${this.label}: ${providerMessage || `HTTP ${response.status}`}`,
          status: response.status,
          code: providerCode,
          retryAfterMs,
          retryable: response.status === 408 || response.status === 409 || response.status === 425 || response.status === 429 || response.status >= 500,
          detail: raw,
        });
      }

      if (!response.body) {
        throw new StreamInterruptedError(`${this.label}: пустой поток ответа`);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let sawCompletion = false;
      let sawToken = false;

      while (true) {
        let read: Awaited<ReturnType<typeof reader.read>>;
        try {
          read = await reader.read();
        } catch (error) {
          if (timeoutKind) throw new ProviderError({ message: 'Провайдер не ответил вовремя', status: 408, retryAfterMs: 1_000 });
          if (isAbortError(error)) throw error;
          throw new StreamInterruptedError(`${this.label}: соединение прервано`);
        }
        if (read.done) break;
        buffer += decoder.decode(read.value, { stream: true }).replace(/\r\n/g, '\n');

        let boundary = buffer.indexOf('\n\n');
        while (boundary !== -1) {
          const block = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const data = block
            .split('\n')
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart())
            .join('\n');

          if (data) {
            if (data === '[DONE]') {
              sawCompletion = true;
            } else {
              let chunk: OpenAiChunk;
              try {
                chunk = JSON.parse(data) as OpenAiChunk;
              } catch {
                // A malformed keepalive/comment must not kill a healthy stream.
                boundary = buffer.indexOf('\n\n');
                continue;
              }
              if (chunk.error) {
                throw new ProviderError({
                  message: chunk.error.message ?? 'Ошибка провайдера в потоке',
                  status: 502,
                  code: chunk.error.code?.toString(),
                });
              }
              const choice = chunk.choices?.[0];
              const rawContent = choice?.delta?.content;
              const content = Array.isArray(rawContent)
                ? rawContent.map((part) => part.text ?? '').join('')
                : rawContent;
              const reasoning = choice?.delta?.reasoning ?? choice?.delta?.reasoning_content;
              if (content) {
                if (!sawToken) {
                  clearTtft();
                  sawToken = true;
                }
                yield { type: 'delta', content };
              }
              if (reasoning) {
                if (!sawToken) {
                  clearTtft();
                  sawToken = true;
                }
                yield { type: 'delta', reasoning };
              }
              const toolCalls = choice?.delta?.tool_calls;
              if (toolCalls) {
                for (const call of toolCalls) {
                  if (!sawToken) {
                    clearTtft();
                    sawToken = true;
                  }
                  yield {
                    type: 'tool_delta',
                    tool: {
                      index: call.index ?? 0,
                      id: call.id,
                      name: call.function?.name,
                      arguments: call.function?.arguments,
                      extra: call.extra_content,
                    },
                  };
                }
              }
              if (chunk.usage) {
                yield {
                  type: 'usage',
                  usage: {
                    inputTokens: chunk.usage.prompt_tokens,
                    outputTokens: chunk.usage.completion_tokens,
                  },
                };
              }
              if (choice?.finish_reason) {
                sawCompletion = true;
                yield { type: 'finish', finishReason: choice.finish_reason };
              }
            }
          }
          boundary = buffer.indexOf('\n\n');
        }
      }

      if (!sawCompletion && sawToken) {
        throw new StreamInterruptedError(`${this.label}: поток завершился без сигнала завершения`);
      }
      if (!sawToken) {
        throw new ProviderError({
          message: `${this.label}: модель вернула пустой ответ`,
          status: 502,
          code: 'EMPTY_RESPONSE',
        });
      }
    } catch (error) {
      if (request.signal.aborted) throw new DOMException('Aborted', 'AbortError');
      if (timeoutKind) {
        throw new ProviderError({
          message: timeoutKind === 'ttft' ? `${this.label}: модель долго не начинает отвечать` : `${this.label}: таймаут ответа`,
          status: 408,
          code: timeoutKind === 'ttft' ? 'TTFT_TIMEOUT' : 'REQUEST_TIMEOUT',
          retryAfterMs: 500,
        });
      }
      if (error instanceof ProviderError) throw error;
      if (isAbortError(error)) {
        throw new ProviderError({ message: `${this.label}: запрос отменён`, status: 499, code: 'ABORTED', retryable: false });
      }
      throw new StreamInterruptedError(error instanceof Error ? error.message : `${this.label}: неизвестная ошибка`);
    } finally {
      clearTimeout(totalTimer);
      clearTtft();
      request.signal.removeEventListener('abort', abortFromCaller);
    }
  }
}
