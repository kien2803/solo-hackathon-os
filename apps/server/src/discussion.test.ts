import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';
import type { FastifyInstance } from 'fastify';
import type { LLMProvider, LLMResponse } from './runtime/providers/types.js';
import type { TeamMessage } from '@shos/shared';

// Group discussion — agents take turns posting in the team room, in
// character, reacting to earlier messages. The test provider returns a
// fixed sentence; a delay option lets a second start() hit the
// DISCUSSION_RUNNING guard while the first is still generating.

let dir: string;
let app: FastifyInstance;
let provider: ChattyProvider;

class ChattyProvider implements LLMProvider {
  name = 'chatty';
  isDemo = false;
  model = 'test-model';
  calls = 0;
  delayMs = 0;
  seen: { role: string; content: string }[][] = [];
  async generate(input: { messages: { role: string; content: string }[] }): Promise<LLMResponse> {
    this.calls++;
    this.seen.push(input.messages);
    if (this.delayMs) await new Promise(r => setTimeout(r, this.delayMs));
    return { content: `take #${this.calls}`, toolCalls: [] };
  }
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shos-discuss-'));
  provider = new ChattyProvider();
  app = buildApp(dir, { baseUrl: null, apiKey: null, model: null }, provider);
  await app.ready();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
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
  const res = await call('POST', '/api/projects', { name: 'P', goal: 'ship a demo' });
  return res.body as { id: string };
}

async function waitQuiet(projectId: string) {
  for (let i = 0; i < 200; i++) {
    const st = (await call('GET', `/api/projects/${projectId}/team/discuss`)).body;
    if (!st.running) return;
    await new Promise(r => setTimeout(r, 25));
  }
  throw new Error('discussion still running');
}

describe('team discussion', () => {
  it('every non-paused member posts once per round, reacting in order', async () => {
    const { id } = await createProject();
    const res = await call('POST', `/api/projects/${id}/team/discuss`,
      { topic: 'is the plan realistic?', rounds: 1 });
    expect(res.status).toBe(202);
    expect(res.body.running).toBe(true);
    await waitQuiet(id);

    const msgs = (await call('GET', `/api/projects/${id}/team`)).body as TeamMessage[];
    const agentMsgs = msgs.filter(m => m.kind === 'agent');
    expect(agentMsgs.length).toBe(7); // the seeded dreamer team
    const actors = new Set(agentMsgs.map(m => m.actor));
    expect(actors.size).toBe(7);
    // The second speaker was shown the first message in its transcript.
    expect(provider.calls).toBe(7);
    expect(provider.seen[1][1].content).toContain('take #1');
    // The system prompt carries the humanizer style rules (default language vi).
    expect(provider.seen[0][0].content).toContain('Cách con người');
    // …and each speaker's lane boundary plus the room's roster.
    expect(provider.seen[0][0].content).toContain('YOUR LANE');
    expect(provider.seen[0][0].content).toContain("Everyone's lane");
    // The room also recorded honest start/end notices.
    expect(msgs.some(m => m.kind === 'event' && m.content.includes('is the plan realistic?'))).toBe(true);
    expect(msgs.some(m => m.kind === 'event' && m.content === 'Team discussion ended')).toBe(true);
  });

  it('refuses a second discussion while one is running', async () => {
    const { id } = await createProject();
    provider.delayMs = 80;
    await call('POST', `/api/projects/${id}/team/discuss`, { rounds: 1 });
    const dup = await call('POST', `/api/projects/${id}/team/discuss`, { rounds: 1 });
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe('DISCUSSION_RUNNING');
    await waitQuiet(id);
  });

  it('reports not-running status and accepts a topic default', async () => {
    const { id } = await createProject();
    const st = (await call('GET', `/api/projects/${id}/team/discuss`)).body;
    expect(st.running).toBe(false);
    const res = await call('POST', `/api/projects/${id}/team/discuss`, {});
    expect(res.status).toBe(202);
    await waitQuiet(id);
  });
});
