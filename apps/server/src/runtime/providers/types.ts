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

export interface LLMProvider {
  name: string;
  /** true when no real model is backing this — output must be labelled. */
  isDemo: boolean;
  model: string | null;
  generate(input: {
    messages: ChatMessage[];
    tools?: ToolDefinition[];
    temperature?: number;
  }): Promise<LLMResponse>;
}
