import type { LlmConfig } from '../../config.js';
import { DemoProvider } from './demo.js';
import { OpenAiProvider } from './openai.js';
import type { LLMProvider } from './types.js';

/**
 * Pick the provider from config. Only an explicitly configured, permitted
 * provider is used — otherwise an honestly-labelled DemoProvider.
 * Per the spec: never silently call a provider outside the allowed list.
 */
export function resolveProvider(llm: LlmConfig): LLMProvider {
  if (llm.baseUrl && llm.apiKey && llm.model) {
    return new OpenAiProvider(llm.baseUrl, llm.apiKey, llm.model);
  }
  return new DemoProvider();
}

export { DemoProvider, OpenAiProvider };
export type { ChatMessage, LLMProvider, LLMResponse, ToolCallRequest, ToolDefinition } from './types.js';
