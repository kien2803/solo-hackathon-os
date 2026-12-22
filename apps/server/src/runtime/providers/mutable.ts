import type { ChatMessage, LLMProvider, LLMResponse, ToolDefinition } from './types.js';

/**
 * MutableProvider — a stable LLMProvider reference whose inner provider can
 * be swapped at runtime (Settings → connect AI). Every consumer holds this
 * one instance, so connecting a real provider takes effect on the NEXT
 * request without a server restart. Attributes delegate to the inner
 * provider so isDemo/name/model always report the live truth.
 */
export class MutableProvider implements LLMProvider {
  constructor(private inner: LLMProvider) {}

  get name(): string { return this.inner.name; }
  get isDemo(): boolean { return this.inner.isDemo; }
  get model(): string | null { return this.inner.model; }

  get current(): LLMProvider { return this.inner; }
  set(provider: LLMProvider): void { this.inner = provider; }

  generate(input: {
    messages: ChatMessage[]; tools?: ToolDefinition[]; temperature?: number;
  }): Promise<LLMResponse> {
    return this.inner.generate(input);
  }
}
