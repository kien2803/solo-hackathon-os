import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';
import { waitForRun } from './test-utils.js';
import type { FastifyInstance } from 'fastify';
import type {
  ExecutionSession, AgentTask, ConversationMessage, UsageRecord,
  AgentHandoff,
} from '@shos/shared';
import type { ExecutionBridge } from './runtime/exec/bridge.js';
import type { LLMProvider, LLMResponse } from './runtime/providers/types.js';

// Blueprint V1 Phase 6 — end-to-end regression across the features added
// in Phases 1–5. These tests drive the real API surface; nothing reaches
// a network or a real repo (demo bridge + demo providers).

/** Fake billed backend — verifies the Devin lifecycle path honestly. */
class FakeDevinBridge implements ExecutionBridge {
  name = 'devin';
  isDemo = false;
  messages: string[] = [];
  stopped = false;
  async dispatch(input: { sessionId: string }) {
    return {
      dispatchId: `devin-${input.sessionId}`,
      runId: `https://app.devin.ai/sessions/devin-${input.sessionId}`,
      worktree: null, worktreeId: null,
    };
  }
  async status() { return 'running' as const; }
  async collect() { return { output: '[devin] done', diffSummary: 'Pull requests:\nhttps://x/pr/9' }; }
  async usage() { return { acus: 3.2 }; }
  async sendMessage(_s: unknown, m: string) { this.messages.push(m); }
  async stop() { this.stopped = true; return 'stopped' as const; }
}

class ScriptedProvider implements LLMProvider {
  name = 'scripted';
  isDemo = false;
  model = 'test-model';
  calls: { name: string; arguments: Record<string, unknown> }[] = [];
  async generate(): Promise<LLMResponse> {
    const [c, ...rest] = this.calls;
    this.calls = rest;
    if (c) return { content: '', toolCalls: [{ id: 'c1', ...c }] };
    return { content: 'done', toolCalls: [] };
  }
}

let dir: string;
let app: FastifyInstance;
let scripted: ScriptedProvider | undefined;

function makeApp(bridge?: ExecutionBridge) {
  return buildApp(dir, { baseUrl: null, apiKey: null, model: null },
    scripted, bridge ? { bridge } : {});
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shos-e2e-'));
  app = makeApp();
  await app.ready();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
  scripted = undefined;
});

async function rebuild(opts: { provider?: LLMProvider; bridge?: ExecutionBridge } = {}) {
  scripted = opts.provider as ScriptedProvider | undefined;
  await app.close();
  app = makeApp(opts.bridge);
  await app.ready();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await app.inject({
    method: method as 'GET', url: path,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });
  return { status: res.statusCode, body: res.statusCode === 204 ? null : res.json() };
}

async function project() {
  return (await call('POST', '/api/projects', { name: 'E2E', goal: 'ship it' }))
    .body as { id: string };
}
async function task(pid: string, agent = 'builder') {
  return (await call('POST', `/api/projects/${pid}/tasks`, {
    title: `T-${Math.random().toString(36).slice(2, 7)}`, assignedAgent: agent,
  })).body as { id: string };
}

describe('execution lifecycle — demo backend e2e', () => {
  it('delegate → poll → collect produces artifact + unverified evidence, task untouched', async () => {
    const p = await project();
    const t = await task(p.id);
    const s = (await call('POST', `/api/tasks/${t.id}/delegate`, {}))
      .body as ExecutionSession;
    expect(s.backend).toBe('demo');

    // demo bridge settles after ~2s
    const deadline = Date.now() + 10_000;
    let cur = s;
    while (!['awaiting_collection', 'completed', 'failed'].includes(cur.status)) {
      if (Date.now() > deadline) throw new Error('session did not settle');
      await new Promise(r => setTimeout(r, 100));
      cur = (await call('GET', `/api/executions/${s.id}`)).body as ExecutionSession;
    }
    expect(cur.status).toBe('awaiting_collection');

    const done = (await call('POST', `/api/executions/${s.id}/collect`))
      .body as ExecutionSession;
    expect(done.status).toBe('completed');
    expect(done.resultSummary).toContain('DEMO');

    // collected result lands as artifact + unverified evidence; the task
    // itself is NOT completed by the worker's claim.
    const arts = (await call('GET', `/api/projects/${p.id}/artifacts`)).body as { path: string }[];
    expect(arts.some(a => a.path === `implementation/exec/${s.id}.md`)).toBe(true);
    const ev = (await call('GET', `/api/projects/${p.id}/evidence`)).body as { status: string }[];
    expect(ev.every(e => e.status === 'unverified')).toBe(true);
    const finalTask = (await call('GET', `/api/projects/${p.id}/tasks`)).body as AgentTask[];
    expect(finalTask.find(x => x.id === t.id)?.status).not.toBe('completed');
  });
});

describe('devin lifecycle e2e (fake billed bridge)', () => {
  async function withDevin() {
    await app.close();
    const bridge = new FakeDevinBridge();
    app = buildApp(dir, { baseUrl: null, apiKey: null, model: null }, undefined, { bridge });
    await app.ready();
    return bridge;
  }

  it('confirm → dispatch → message → cancel records stopped + ACU', async () => {
    const bridge = await withDevin();
    const p = await project();
    // Devin sessions must be bound to a registered git_remote repo.
    await call('POST', `/api/projects/${p.id}/repositories`, {
      name: 'app', kind: 'git_remote', locator: 'acme/app',
    });
    const t = await task(p.id);
    const s = (await call('POST', `/api/tasks/${t.id}/delegate`, { confirmed: true }))
      .body as ExecutionSession;
    expect(s.dispatchId).toBe(`devin-${s.id}`);

    const msg = await call('POST', `/api/executions/${s.id}/message`,
      { message: 'also add tests' });
    expect(msg.status).toBe(200);
    expect(bridge.messages).toEqual(['also add tests']);

    const cancelled = (await call('POST', `/api/executions/${s.id}/cancel`))
      .body as ExecutionSession;
    expect(cancelled.status).toBe('cancelled');
    expect(bridge.stopped).toBe(true);

    const usage = (await call('GET', `/api/projects/${p.id}/usage`))
      .body as { records: UsageRecord[] };
    const acu = usage.records.find(r => r.kind === 'devin_acu');
    expect(acu?.metricSource).toBe('actual');
    expect(acu?.units).toBe(3.2);
  });

  it('non-devin backends reject session messages with a clear error', async () => {
    const p = await project();
    const t = await task(p.id);
    const s = (await call('POST', `/api/tasks/${t.id}/delegate`, {}))
      .body as ExecutionSession;
    const res = await call('POST', `/api/executions/${s.id}/message`, { message: 'hi' });
    expect(res.status).toBe(400);
  });
});

describe('persistence across restart', () => {
  it('conversations, usage records and handoffs survive an app restart', async () => {
    const p = await project();
    const conv = (await call('POST', `/api/projects/${p.id}/conversations`,
      { agentId: 'research' })).body as { id: string };
    await call('POST', `/api/conversations/${conv.id}/messages`, { content: 'persist me' });
    const handoffTask = await task(p.id, 'research');

    // restart the app on the same data dir
    await app.close();
    app = buildApp(dir, { baseUrl: null, apiKey: null, model: null });
    await app.ready();

    const loaded = (await call('GET', `/api/conversations/${conv.id}`))
      .body as { messages: ConversationMessage[] };
    expect(loaded.messages.some(m => m.content === 'persist me')).toBe(true);

    const usage = (await call('GET', `/api/projects/${p.id}/usage`))
      .body as { records: UsageRecord[] };
    expect(usage.records.length).toBeGreaterThan(0);

    const tasks = (await call('GET', `/api/projects/${p.id}/tasks`)).body as AgentTask[];
    expect(tasks.some(t => t.id === handoffTask.id)).toBe(true);
  });
});

describe('handoff → spawned-task chain e2e', () => {
  it('agent hands off → Founder accepts + spawns → receiver task carries context', async () => {
    const sp = new ScriptedProvider();
    await rebuild({ provider: sp });
    const p = await project();
    const t = await task(p.id, 'research');

    sp.calls = [
      { name: 'handoff.create', arguments: {
        toAgent: 'architect', objective: 'Design the API',
        findings: 'problem brief validated', nextAction: 'draft contracts',
        acceptanceCriteria: 'reviewed by Founder',
      } },
    ];
    const run = (await call('POST', `/api/tasks/${t.id}/run`)).body as { id: string };
    await waitForRun(app, run.id);

    const [h] = (await call('GET', `/api/projects/${p.id}/handoffs`))
      .body as AgentHandoff[];
    expect(h.status).toBe('pending');

    const decided = (await call('POST', `/api/handoffs/${h.id}/decide`,
      { decision: 'accepted', createTask: true })).body as AgentHandoff;
    expect(decided.resultTaskId).toBeTruthy();
    expect(decided.resultTaskId).not.toBe(t.id);

    // The spawned task is a real, runnable task assigned to the receiver.
    const spawned = (await call('GET', `/api/tasks/${decided.resultTaskId}`))
      .body as AgentTask;
    expect(spawned.assignedAgent).toBe('architect');
    expect(spawned.description).toContain('problem brief validated');

    // The spawned task runs under the same pipeline — scripted provider
    // finishes it with a plain final message.
    const run2 = (await call('POST', `/api/tasks/${spawned.id}/run`)).body as { id: string };
    await waitForRun(app, run2.id);
    const after = (await call('GET', `/api/runs/${run2.id}`)).body as { status: string };
    expect(['completed', 'review']).toContain(after.status);
  });
});
