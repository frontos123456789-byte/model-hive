import { afterEach, describe, expect, it, vi } from 'vitest';
import { OpenAiCompatibleProvider, stripForGemini } from '../src/providers/openaiCompatible.js';
import type { ModelDefinition } from '../src/types.js';

const model = { id: 'g', upstreamModel: 'gemini-x', maxOutput: 1000 } as unknown as ModelDefinition;

function provider() {
  return new OpenAiCompatibleProvider({ id: 'google', label: 'Google AI Studio', apiKey: 'k', baseUrl: 'https://example.test/v1' });
}

afterEach(() => vi.unstubAllGlobals());

describe('Gemini OpenAI-compatible quirks', () => {
  it('drops additionalProperties from tool schemas', () => {
    expect(stripForGemini({ type: 'object', additionalProperties: false, properties: { a: { type: 'object', additionalProperties: false } } })).toEqual({
      type: 'object',
      properties: { a: { type: 'object' } },
    });
  });

  it("shows Google's error text from its array-shaped error body", async () => {
    vi.stubGlobal('fetch', async () => new Response('[{"error":{"code":400,"message":"Function call is missing a thought_signature","status":"INVALID_ARGUMENT"}}]', { status: 400 }));
    const stream = provider().stream({ model, messages: [{ role: 'user', content: 'hi' }], purpose: 'chat', temperature: 0.5, maxTokens: 100, signal: new AbortController().signal });
    await expect(stream.next()).rejects.toMatchObject({ status: 400, message: 'Google AI Studio: Function call is missing a thought_signature' });
  });

  it('reads extra_content from tool calls and sends it back', async () => {
    let sent = '';
    vi.stubGlobal('fetch', async (_url: string, init: { body: string }) => {
      sent = init.body;
      const chunk = { choices: [{ delta: { tool_calls: [{ index: 0, id: 'c1', function: { name: 'f', arguments: '{}' }, extra_content: { google: { thought_signature: 'sig' } } }] }, finish_reason: 'tool_calls' }] };
      return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { status: 200 });
    });
    const events = [];
    for await (const event of provider().stream({
      model,
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: '', toolCalls: [{ id: 'c0', name: 'f', arguments: '{}', extra: { google: { thought_signature: 'old' } } }] },
        { role: 'tool', content: 'ok', toolCallId: 'c0' },
      ],
      purpose: 'chat',
      temperature: 0.5,
      maxTokens: 100,
      signal: new AbortController().signal,
    })) events.push(event);
    expect(events[0]).toMatchObject({ type: 'tool_delta', tool: { extra: { google: { thought_signature: 'sig' } } } });
    expect(JSON.parse(sent).messages[1].tool_calls[0].extra_content).toEqual({ google: { thought_signature: 'old' } });
  });
});
