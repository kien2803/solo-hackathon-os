import type { ChatMessage, LLMProvider, LLMResponse, ToolDefinition } from './types';

interface OaiMessage {
  role: string;
  content: string | null;
  tool_call_id?: string;
  tool_calls?: {
    id: string;
    type: 'function';
    function: { name: string; arguments: string };
  }[];
}

function toOai(m: ChatMessage): OaiMessage {
  const base: OaiMessage = { role: m.role, content: m.content };
  if (m.role === 'tool' && m.toolCallId) base.tool_call_id = m.toolCallId;
  if (m.toolCalls?.length) {
    base.tool_calls = m.toolCalls.map(tc => ({
      id: tc.id, type: 'function' as const,
      function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
    }));
  }
  return base;
}

/**
 * OpenAI-compatible chat/completions adapter. Works with OpenAI, OpenRouter,
 * Azure (with appropriate base URL), and local servers (Ollama, LM Studio)
 * that expose the same shape. Configured entirely via env vars.
 */
export class OpenAiProvider implements LLMProvider {
  name = 'openai-compatible';
  isDemo = false;

  constructor(
    private baseUrl: string,
    private apiKey: string,
    public model: string,
  ) {}

  async generate(input: {
    messages: ChatMessage[];
    tools?: ToolDefinition[];
    temperature?: number;
    maxTokens?: number;
  }): Promise<LLMResponse> {
    const url = this.baseUrl.replace(/\/+$/, '') + '/chat/completions';
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        messages: input.messages.map(toOai),
        tools: input.tools?.map(t => ({
          type: 'function',
          function: { name: t.name, description: t.description, parameters: t.parameters },
        })),
        tool_choice: input.tools?.length ? 'auto' : undefined,
        temperature: input.temperature ?? 0.2,
        max_tokens: input.maxTokens,
      }),
      signal: AbortSignal.timeout(90_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      // Upstream bodies can contain request/account details — log them
      // server-side; the thrown error (→ run records, UI) stays generic.
      console.error(`LLM request failed: HTTP ${res.status} ${text.slice(0, 500)}`);
      throw new Error(`LLM request failed: HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      choices: { message: OaiMessage }[];
      usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
    };
    const msg = data.choices?.[0]?.message ?? { role: 'assistant', content: '' };
    return {
      content: msg.content ?? '',
      toolCalls: (msg.tool_calls ?? []).map(tc => ({
        id: tc.id,
        name: tc.function.name,
        arguments: safeParse(tc.function.arguments),
      })),
      usage: data.usage
        ? {
            promptTokens: data.usage.prompt_tokens,
            completionTokens: data.usage.completion_tokens,
            totalTokens: data.usage.total_tokens,
          }
        : undefined,
    };
  }
}

function safeParse(raw: string): Record<string, unknown> {
  try {
    const v = JSON.parse(raw);
    return typeof v === 'object' && v !== null ? v as Record<string, unknown> : {};
  } catch {
    return {};
  }
}
