import type { DatabaseSync } from 'node:sqlite';
import { newId, now } from '@shos/shared';
import type { Conversation, ConversationMessage, AgentTask } from '@shos/shared';
import { notFound, DomainError } from '../domain/errors.js';
import { parseJson } from '../db/database.js';
import type { EventLog } from '../domain/event-log.js';
import type { AgentRegistry } from '../domain/agents.js';
import type { ProjectService } from '../domain/projects.js';
import type { TaskService } from '../domain/tasks.js';
import type { ArtifactManager } from '../domain/artifacts.js';
import type { SkillResolver } from '../skills/resolver.js';
import type { LLMProvider } from '../runtime/providers/types.js';
import type { UsageLedger } from '../usage/ledger.js';
import type { BudgetGuard } from '../usage/budget-guard.js';
import { meteredGenerate } from '../usage/metered.js';
import { buildChatMessages } from './context.js';

// ConversationService — persistent Founder↔agent chat (Blueprint Phase 2).
//
// Design decisions:
// - Chat turns are reasoning-only (no tools): the typed tool path stays
//   behind task runs. `convertToTask` is the honest bridge from talk to
//   work — it creates a real task assigned to that agent, which the
//   existing run + review machinery then governs.
// - Agent turns record the resolved skill ids + provider + usage, so a
//   chat transcript is auditable the same way runs are.
// - Paused agents refuse replies (same gate as runs).

interface ConvRow {
  id: string; project_id: string; agent_id: string; title: string;
  status: string; task_id: string | null; created_at: string; updated_at: string;
}
interface MsgRow {
  id: string; conversation_id: string; role: string; content: string;
  skills: string; usage: string | null; provider: string | null; created_at: string;
}

function toConversation(r: ConvRow): Conversation {
  return {
    id: r.id, projectId: r.project_id, agentId: r.agent_id, title: r.title,
    status: r.status as Conversation['status'], taskId: r.task_id,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
function toMessage(r: MsgRow): ConversationMessage {
  return {
    id: r.id, conversationId: r.conversation_id, role: r.role as ConversationMessage['role'],
    content: r.content, skills: parseJson<string[]>(r.skills, []),
    usage: r.usage ? parseJson(r.usage, null) : null,
    provider: r.provider, createdAt: r.created_at,
  };
}

export class ConversationService {
  constructor(
    private db: DatabaseSync,
    private events: EventLog,
    private agents: AgentRegistry,
    private projects: ProjectService,
    private tasks: TaskService,
    private artifacts: ArtifactManager,
    private skillResolver: SkillResolver,
    private provider: LLMProvider,
    private usage?: UsageLedger,
    private budget?: BudgetGuard,
  ) {}

  create(input: { projectId: string; agentId: string; title?: string }, actor = 'human'): Conversation {
    this.projects.get(input.projectId); // 404
    const agent = this.agents.get(input.agentId); // 404
    const t = now();
    const conv: Conversation = {
      id: newId('conv'), projectId: input.projectId, agentId: agent.id,
      title: input.title?.trim() || `Chat with ${agent.name}`,
      status: 'active', taskId: null, createdAt: t, updatedAt: t,
    };
    this.db.prepare(`
      INSERT INTO conversations (id, project_id, agent_id, title, status, task_id, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
    `).run(conv.id, conv.projectId, conv.agentId, conv.title, conv.status, t, t);
    this.events.append(input.projectId, 'conversation.started', actor,
      `Conversation started with ${agent.name}`,
      { data: { conversationId: conv.id, agentId: agent.id } });
    return conv;
  }

  list(projectId: string): Conversation[] {
    const rows = this.db.prepare(
      'SELECT * FROM conversations WHERE project_id = ? ORDER BY updated_at DESC',
    ).all(projectId) as unknown as ConvRow[];
    return rows.map(toConversation);
  }

  get(id: string): Conversation {
    const row = this.db.prepare('SELECT * FROM conversations WHERE id = ?')
      .get(id) as ConvRow | undefined;
    if (!row) throw notFound(`Conversation '${id}'`);
    return toConversation(row);
  }

  messages(conversationId: string): ConversationMessage[] {
    this.get(conversationId); // 404
    const rows = this.db.prepare(
      'SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at ASC, rowid ASC',
    ).all(conversationId) as unknown as MsgRow[];
    return rows.map(toMessage);
  }

  /** Founder posts a message; the agent replies. Returns the agent's reply. */
  async say(conversationId: string, content: string, actor = 'human'): Promise<ConversationMessage> {
    const conv = this.get(conversationId);
    if (conv.status !== 'active') {
      throw new DomainError('CONV_STATE', `conversation is ${conv.status}`, 409);
    }
    if (!content.trim()) throw new DomainError('BAD_INPUT', 'message content is required');
    const agent = this.agents.get(conv.agentId);
    if (agent.status === 'paused') {
      throw new DomainError('AGENT_PAUSED',
        `agent '${agent.id}' is paused — resume it before chatting`, 409);
    }

    const founderMsg = this.append(conversationId, 'founder', content.trim());
    this.events.append(conv.projectId, 'conversation.message', actor,
      `Founder → ${agent.name}: "${content.trim().slice(0, 80)}"`,
      { data: { conversationId, messageId: founderMsg.id } });

    const resolved = this.skillResolver.resolve(agent);
    const project = this.projects.get(conv.projectId);
    const artifactPaths = this.artifacts.list(conv.projectId).map(a => a.path).slice(0, 30);
    const history = this.messages(conversationId);
    const messages = buildChatMessages({
      agent, conversation: conv, instructions: resolved.instructions,
      project: { name: project.name, goal: project.goal, description: project.description },
      artifactPaths, history,
    });

    let reply: ConversationMessage;
    try {
      // Phase 8: single metered path — budget check, reservation, reconcile.
      const resp = await meteredGenerate(
        { provider: this.provider, usage: this.usage, budget: this.budget },
        { projectId: conv.projectId, agentId: agent.id, conversationId },
        // Founder is waiting on this reply — interactive priority jumps
        // queued background work; chat answers stay short.
        { messages, tools: [], maxTokens: 320, priority: 'interactive' },
      );
      // An empty completion is not a reply — record it honestly instead
      // of rendering a blank agent bubble.
      reply = resp.content.trim()
        ? this.append(conversationId, 'agent', resp.content, {
            skills: resolved.skillIds,
            usage: resp.usage ?? null,
            provider: this.provider.name + (this.provider.isDemo ? ' (DEMO)' : ''),
          })
        : this.append(conversationId, 'system',
            `⚠️ ${agent.name} returned an empty reply — the provider produced no content.`);
    } catch (e) {
      // Budget/policy errors are real failures the Founder must see — let
      // them surface as API errors, not silent thread messages. The founder
      // message is already persisted, so bump updated_at before surfacing.
      // (LLM_PROVIDER_FAILED is not a policy failure — it gets the honest
      // in-thread treatment below.)
      if (e instanceof DomainError && e.code !== 'LLM_PROVIDER_FAILED') {
        this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?')
          .run(now(), conversationId);
        throw e;
      }
      // Provider failures get an honest system message in the thread, not
      // a fabricated agent reply.
      reply = this.append(conversationId, 'system',
        `⚠️ ${agent.name} could not reply — provider request failed: ${(e as Error).message}`);
    }
    this.db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(now(), conversationId);
    this.events.append(conv.projectId, 'conversation.message', `agent:${agent.id}`,
      reply.role === 'agent'
        ? `${agent.name} replied in conversation ${conversationId}`
        : `${agent.name} could not reply in conversation ${conversationId} (see thread)`,
      { data: { conversationId, messageId: reply.id } });
    return reply;
  }

  /** Convert the conversation into a formal task assigned to its agent. */
  convertToTask(conversationId: string, input: { title?: string } = {}, actor = 'human'): AgentTask {
    const conv = this.get(conversationId);
    if (conv.taskId) return this.tasks.get(conv.taskId); // idempotent
    const msgs = this.messages(conversationId);
    const summary = msgs.slice(-6).map(m => `${m.role}: ${m.content.slice(0, 300)}`).join('\n');
    const task = this.tasks.create({
      projectId: conv.projectId,
      title: input.title?.trim() || conv.title || `Work from conversation ${conversationId}`,
      description:
        `Converted from conversation ${conversationId} with agent:${conv.agentId}.\n\n` +
        `Recent context:\n${summary}`,
      assignedAgent: conv.agentId,
    }, actor);
    this.db.prepare('UPDATE conversations SET task_id = ?, updated_at = ? WHERE id = ?')
      .run(task.id, now(), conversationId);
    this.append(conversationId, 'system',
      `Conversation converted to task "${task.title}" (${task.id}) — now governed by the task/review flow.`);
    this.events.append(conv.projectId, 'conversation.converted', actor,
      `Conversation ${conversationId} → task "${task.title}"`,
      { taskId: task.id, data: { conversationId } });
    return task;
  }

  archive(conversationId: string, actor = 'human'): Conversation {
    const conv = this.get(conversationId);
    this.db.prepare(`UPDATE conversations SET status = 'archived', updated_at = ? WHERE id = ?`)
      .run(now(), conversationId);
    this.events.append(conv.projectId, 'conversation.archived', actor,
      `Conversation ${conversationId} archived`, { data: { conversationId } });
    return this.get(conversationId);
  }

  private append(conversationId: string, role: ConversationMessage['role'], content: string,
    opts: { skills?: string[]; usage?: ConversationMessage['usage']; provider?: string | null } = {},
  ): ConversationMessage {
    const msg: ConversationMessage = {
      id: newId('msg'), conversationId, role, content,
      skills: opts.skills ?? [], usage: opts.usage ?? null,
      provider: opts.provider ?? null, createdAt: now(),
    };
    this.db.prepare(`
      INSERT INTO messages (id, conversation_id, role, content, skills, usage, provider, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(msg.id, conversationId, role, content,
      JSON.stringify(msg.skills), msg.usage ? JSON.stringify(msg.usage) : null,
      msg.provider, msg.createdAt);
    return msg;
  }
}
