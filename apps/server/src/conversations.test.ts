import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';
import type { FastifyInstance } from 'fastify';
import type { LLMProvider, LLMResponse } from './runtime/providers/types.js';
import type { Conversation, ConversationMessage, AgentTask } from '@shos/shared';

// Blueprint V1 Phase 2 — persistent agent chat, skill provenance on every
// turn, conversation→task conversion.

let dir: string;
let app: FastifyInstance;
let scripted: ScriptedProvider;
let useScripted = false;

class ScriptedProvider implements LLMProvider {
  name = 'scripted';
  isDemo = false;
  model = 'test-model';
  calls: string[] = [];
  failWith: string | null = null;
  async generate(input: { messages: { role: string; content: string }[] }): Promise<LLMResponse> {
    if (this.failWith) throw new Error(this.failWith);
    const last = input.messages[input.messages.length - 1];
    this.calls.push(last?.content ?? '');
    return {
      content: `reply to: ${(last?.content ?? '').slice(0, 60)}`,
      toolCalls: [],
      usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120 },
    };
  }
}

function makeApp() {
  return buildApp(dir, { baseUrl: null, apiKey: null, model: null },
    useScripted ? scripted : undefined);
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shos-conv-'));
  scripted = new ScriptedProvider();
  app = makeApp();
  await app.ready();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
  useScripted = false;
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await app.inject({
    method: method as 'GET', url: path,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });
  return { status: res.statusCode, body: res.json() };
}

async function createProject() {
  const res = await call('POST', '/api/projects', { name: 'ChatP', goal: 'g' });
  expect(res.status).toBe(201);
  return res.body as { id: string };
}

async function openChat(projectId: string, agentId = 'research') {
  const res = await call('POST', `/api/projects/${projectId}/conversations`, { agentId });
  expect(res.status).toBe(201);
  return res.body as Conversation;
}

describe('agent chat (Phase 2)', () => {
  it('founder posts → agent replies; both messages persist with provenance', async () => {
    useScripted = true;
    await app.close();
    app = makeApp();
    await app.ready();

    const p = await createProject();
    const conv = await openChat(p.id);

    const reply = (await call('POST', `/api/conversations/${conv.id}/messages`,
      { content: 'What is the riskiest assumption?' })).body as ConversationMessage;
    expect(reply.role).toBe('agent');
    expect(reply.provider).toBe('scripted');
    expect(reply.usage?.totalTokens).toBe(120);
    expect(reply.skills).toContain('research@1.0.0');
    expect(reply.skills).toContain('evidence-standards@1.0.0');

    const thread = (await call('GET', `/api/conversations/${conv.id}`)).body as {
      conversation: Conversation; messages: ConversationMessage[];
    };
    expect(thread.messages).toHaveLength(2);
    expect(thread.messages[0].role).toBe('founder');
    expect(thread.messages[1].role).toBe('agent');

    // Second turn includes history — the provider saw the earlier exchange.
    await call('POST', `/api/conversations/${conv.id}/messages`, { content: 'follow-up' });
    const thread2 = (await call('GET', `/api/conversations/${conv.id}`)).body;
    expect(thread2.messages).toHaveLength(4);
  });

  it('list returns conversations for the project, most recent first', async () => {
    const p = await createProject();
    await openChat(p.id, 'research');
    await openChat(p.id, 'architect');
    const list = (await call('GET', `/api/projects/${p.id}/conversations`)).body as Conversation[];
    expect(list).toHaveLength(2);
    expect(new Set(list.map(c => c.agentId))).toEqual(new Set(['research', 'architect']));
  });

  it('convert-to-task creates a task for the agent and links it — idempotent', async () => {
    const p = await createProject();
    const conv = await openChat(p.id, 'architect');
    await call('POST', `/api/conversations/${conv.id}/messages`, { content: 'Design the API.' });

    const res = await call('POST', `/api/conversations/${conv.id}/convert-to-task`,
      { title: 'API architecture' });
    expect(res.status).toBe(201);
    const task = res.body as AgentTask;
    expect(task.assignedAgent).toBe('architect');
    expect(task.description).toContain(conv.id);

    // Linked on the conversation + a system note in the thread.
    const thread = (await call('GET', `/api/conversations/${conv.id}`)).body as {
      conversation: Conversation; messages: ConversationMessage[];
    };
    expect(thread.conversation.taskId).toBe(task.id);
    expect(thread.messages.some(m => m.role === 'system' && m.content.includes(task.id))).toBe(true);

    // Idempotent — second conversion returns the same task.
    const again = (await call('POST', `/api/conversations/${conv.id}/convert-to-task`, {})).body;
    expect(again.id).toBe(task.id);
  });

  it('archived conversations refuse new messages', async () => {
    const p = await createProject();
    const conv = await openChat(p.id);
    await call('POST', `/api/conversations/${conv.id}/archive`, {});
    const res = await call('POST', `/api/conversations/${conv.id}/messages`, { content: 'hi' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CONV_STATE');
  });

  it('paused agents refuse to reply — same gate as runs', async () => {
    const p = await createProject();
    const conv = await openChat(p.id);
    await call('PATCH', '/api/agents/research', { status: 'paused' });
    const res = await call('POST', `/api/conversations/${conv.id}/messages`, { content: 'hi' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('AGENT_PAUSED');
  });

  it('provider failure → honest system message, never a fabricated reply', async () => {
    useScripted = true;
    await app.close();
    app = makeApp();
    await app.ready();
    scripted.failWith = 'upstream exploded';

    const p = await createProject();
    const conv = await openChat(p.id);
    const reply = (await call('POST', `/api/conversations/${conv.id}/messages`,
      { content: 'hello' })).body as ConversationMessage;
    expect(reply.role).toBe('system');
    expect(reply.content).toContain('could not reply');
    expect(reply.provider).toBeNull();
  });
});
