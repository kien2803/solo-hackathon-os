// Provider abstraction — the only interface the engine knows.
// Swapping a model never touches the Orchestrator or the executor.

export interface ToolCallRequest {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  toolCallId?: string; // for role 'tool'
  toolCalls?: ToolCallRequest[]; // for role 'assistant'
}

export interface ToolParameter {
  type: 'string' | 'number' | 'boolean' | 'string[]';
  description: string;
}

export interface ToolDefinition {
  name: string;
  description: string;
  parameters: {
    type: 'object';
    properties: Record<string, ToolParameter>;
    required: string[];
  };
}

export interface LLMResponse {
  content: string;
  toolCalls: ToolCallRequest[];
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
}

/** Queue priority — only meaningful behind a QueuedProvider. Local
 *  models serialize inference anyway, so ordering the queue is what
 *  decides whether a founder-facing answer waits behind a background
 *  discussion round or jumps it. */
export type LlmPriority = 'interactive' | 'normal' | 'background';

export interface LLMProvider {
  name: string;
  /** true when no real model is backing this — output must be labelled. */
  isDemo: boolean;
  model: string | null;
  generate(input: {
    messages: ChatMessage[];
    tools?: ToolDefinition[];
    temperature?: number;
    /** Completion cap — the cheapest token is the one never generated. */
    maxTokens?: number;
    priority?: LlmPriority;
  }): Promise<LLMResponse>;
}
