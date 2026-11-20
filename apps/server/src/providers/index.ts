import { config } from '../env.js';
import type { ProviderId } from '../types.js';
import { MockProvider } from './mock.js';
import { OpenAiCompatibleProvider } from './openaiCompatible.js';
import type { ModelProvider } from './types.js';

export function createProviders(): Map<ProviderId, ModelProvider> {
  const providers = new Map<ProviderId, ModelProvider>();

  providers.set(
    'openrouter',
    new OpenAiCompatibleProvider({
      id: 'openrouter',
      label: 'OpenRouter',
      apiKey: config.providers.openrouter.apiKey,
      baseUrl: config.providers.openrouter.baseUrl,
      extraHeaders: {
        'HTTP-Referer': config.providers.openrouter.siteUrl || config.webOrigin,
        'X-Title': config.providers.openrouter.appName,
      },
      requestTimeoutMs: config.portTimeoutMs,
      ttftTimeoutMs: config.ttftTimeoutMs,
    }),
  );
  providers.set(
    'groq',
    new OpenAiCompatibleProvider({
      id: 'groq',
      label: 'Groq',
      apiKey: config.providers.groq.apiKey,
      baseUrl: config.providers.groq.baseUrl,
      requestTimeoutMs: config.portTimeoutMs,
      ttftTimeoutMs: config.ttftTimeoutMs,
    }),
  );
  providers.set(
    'cerebras',
    new OpenAiCompatibleProvider({
      id: 'cerebras',
      label: 'Cerebras',
      apiKey: config.providers.cerebras.apiKey,
      baseUrl: config.providers.cerebras.baseUrl,
      requestTimeoutMs: config.portTimeoutMs,
      ttftTimeoutMs: config.ttftTimeoutMs,
    }),
  );
  providers.set(
    'google',
    new OpenAiCompatibleProvider({
      id: 'google',
      label: 'Google AI Studio',
      apiKey: config.providers.google.apiKey,
      baseUrl: config.providers.google.baseUrl,
      requestTimeoutMs: config.portTimeoutMs,
      ttftTimeoutMs: config.ttftTimeoutMs,
    }),
  );
  if (config.mockProvider) providers.set('mock', new MockProvider());

  return providers;
}

export function configuredProviderIds(providers: Map<ProviderId, ModelProvider>): Set<string> {
  return new Set([...providers.values()].filter((provider) => provider.configured).map((provider) => provider.id));
}
