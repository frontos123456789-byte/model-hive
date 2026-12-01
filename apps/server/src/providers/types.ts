import type { LlmMessage, ModelDefinition, ProviderId, ProviderStreamEvent } from '../types.js';

export type LlmPurpose = 'chat' | 'code' | 'review' | 'repair';

export interface LlmToolSpec {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export interface LlmRequest {
  model: ModelDefinition;
  messages: LlmMessage[];
  temperature: number;
  maxTokens: number;
  purpose: LlmPurpose;
  signal: AbortSignal;
  tools?: LlmToolSpec[];
}

export interface ModelProvider {
  id: ProviderId;
  label: string;
  configured: boolean;
  stream(request: LlmRequest): AsyncGenerator<ProviderStreamEvent>;
}
