import type { ChatMessage } from '../runtime/providers/types.js';
import type { Conversation, ConversationMessage, Agent } from '@shos/shared';
import { humanStyle } from '../team/humanize.js';

// Conversation context builder — what the agent sees in a chat turn.
// Unlike a task run, chat is conversational: the system prompt is the
// resolved skill instructions plus a chat-mode note, and the history is
// the bounded tail of the conversation. No tools are offered — converting
// to a task is the bridge from talk to work.

const MAX_HISTORY = 20;
const MAX_CONTENT_CHARS = 4_000;

export function buildChatMessages(input: {
  agent: Agent;
  conversation: Conversation;
  instructions: string;
  project: { name: string; goal: string; description: string };
  artifactPaths: string[];
  history: ConversationMessage[];
}): ChatMessage[] {
  const system =
    `${input.instructions}\n\n` +
    `## Chat mode\n` +
    `You are in a direct conversation with the Founder — not a task run.\n` +
    `- Project: ${input.project.name} — goal: ${input.project.goal || '(none set)'}\n` +
    (input.project.description ? `- Description: ${input.project.description}\n` : '') +
    (input.artifactPaths.length
      ? `- Workspace artifacts: ${input.artifactPaths.join(', ')}\n` : '') +
    `- Answer conversationally and concretely. You have no tools in chat — ` +
    `if the Founder wants a deliverable, say so plainly: the conversation ` +
    `can be converted into a task, which runs with your full tool set.\n` +
    `- The same evidence rules apply: never invent facts, sources or results.\n` +
    `- Match the Founder's language — Vietnamese in, Vietnamese out.\n\n` +
    humanStyle('en');

  const history = input.history.slice(-MAX_HISTORY).map(m => ({
    role: (m.role === 'founder' ? 'user' : m.role === 'agent' ? 'assistant' : 'system') as ChatMessage['role'],
    content: m.content.slice(0, MAX_CONTENT_CHARS),
  }));
  return [{ role: 'system', content: system }, ...history];
}
