import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';
import type { FastifyInstance } from 'fastify';
import type { ExecutionSession, UsageRecord, BudgetPolicy } from '@shos/shared';
import type { ExecutionBridge } from './runtime/exec/bridge.js';
import type { LLMProvider, LLMResponse } from './runtime/providers/types.js';

// Phase 4 — usage ledger, budget guard, Devin session governance.
// The "Devin" bridge here is a fake that satisfies the ExecutionBridge
// contract (plus `usage()`) — no network is touched; the point is that the
// service layer treats a billed backend honestly: confirmation required,
// sessions + ACU recorded, budgets enforced.

class FakeDevinBridge implements ExecutionBridge {
  name = 'devin';
  isDemo = false;
  acus: number | null = 7.5;
  async dispatch(input: { sessionId: string }) {
    return {
      dispatchId: `devin-${input.sessionId}`,
      runId: `https://app.devin.ai/sessions/devin-${input.sessionId}`,
      worktree: null, worktreeId: null,
    };
  }
  async status() { return 'done' as const; }
  async collect() {
    return { output: '[devin] opened a PR', diffSummary: 'Pull requests:\nhttps://x/pr/1' };
  }
  async stop() { return 'stopped' as const; }
  async usage() { return { acus: this.acus }; }
}

// A non-demo provider that returns real usage numbers — its records land
// in the ledger as 'actual' and count against budgets.
class MeteredProvider implements LLMProvider {
  name = 'metered';
  isDemo = false;
  model = 'metered-1';
  async generate(): Promise<LLMResponse> {
    return {
      content: 'ok', toolCalls: [],
      usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
    };
  }
}

let dir: string;
let app: FastifyInstance;
let providerOverride: LLMProvider | undefined;

function makeApp(bridge?: ExecutionBridge) {
  return buildApp(dir, { baseUrl: null, apiKey: null, model: null },
    providerOverride, bridge ? { bridge } : {});
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shos-usage-'));
  app = makeApp();
  await app.ready();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
  providerOverride = undefined;
});

async function rebuild(bridge?: ExecutionBridge) {
  await app.close();
  app = makeApp(bridge);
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

async function createProject() {
  const res = await call('POST', '/api/projects', { name: 'UsageP', goal: 'g' });
  return res.body as { id: string };
}
async function createTask(projectId: string) {
  const res = await call('POST', `/api/projects/${projectId}/tasks`, {
    title: 'Build it', assignedAgent: 'builder',
  });
  return res.body as { id: string };
}
async function usageOf(projectId: string) {
  const res = await call('GET', `/api/projects/${projectId}/usage`);
  return res.body as {
    records: UsageRecord[]; policies: BudgetPolicy[];
    summary: { llmTokens: { tokens: number }; sessions: { count: number };
      devinAcus: { units: number } };
  };
}

describe('usage ledger — conversations', () => {
  it('records an llm_tokens row per agent reply', async () => {
    const p = await createProject();
    const conv = (await call('POST', `/api/projects/${p.id}/conversations`,
      { agentId: 'research' })).body as { id: string };
    await call('POST', `/api/conversations/${conv.id}/messages`, { content: 'hello?' });
    const u = await usageOf(p.id);
    const llm = u.records.filter(r => r.kind === 'llm_tokens');
    expect(llm.length).toBe(1);
    expect(llm[0].conversationId).toBe(conv.id);
    expect(llm[0].agentId).toBe('research');
    // demo provider reports synthetic usage → labelled 'estimated', never 'actual'
    expect(['estimated', 'unavailable']).toContain(llm[0].metricSource);
  });
});

describe('devin session governance', () => {
  it('refuses a billed devin session without explicit confirmation', async () => {
    await rebuild(new FakeDevinBridge());
    const p = await createProject();
    const t = await createTask(p.id);
    const res = await call('POST', `/api/tasks/${t.id}/delegate`, {});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CONFIRMATION_REQUIRED');
  });

  it('dispatches with confirmed:true and records session + ACU on collect', async () => {
    await rebuild(new FakeDevinBridge());
    const p = await createProject();
    const t = await createTask(p.id);
    const res = await call('POST', `/api/tasks/${t.id}/delegate`, { confirmed: true });
    expect(res.status).toBe(201);
    const session = res.body as ExecutionSession;
    expect(session.backend).toBe('devin');
    expect(session.dispatchId).toMatch(/^devin-/);

    const done = (await call('GET', `/api/executions/${session.id}`)).body as ExecutionSession;
    expect(done.status).toBe('awaiting_collection');
    const collected = (await call('POST', `/api/executions/${session.id}/collect`))
      .body as ExecutionSession;
    expect(collected.status).toBe('completed');

    const u = await usageOf(p.id);
    expect(u.summary.sessions.count).toBe(1);
    const acu = u.records.find(r => r.kind === 'devin_acu');
    expect(acu?.units).toBe(7.5);
    expect(acu?.metricSource).toBe('actual');
  });

  it('records metric unavailable when the provider reports no ACU', async () => {
    const bridge = new FakeDevinBridge();
    bridge.acus = null;
    await rebuild(bridge);
    const p = await createProject();
    const t = await createTask(p.id);
    const s = (await call('POST', `/api/tasks/${t.id}/delegate`, { confirmed: true }))
      .body as ExecutionSession;
    await call('POST', `/api/executions/${s.id}/collect`);
    const u = await usageOf(p.id);
    const acu = u.records.find(r => r.kind === 'devin_acu');
    expect(acu?.metricSource).toBe('unavailable');
    expect(acu?.units).toBeNull();
  });
});

describe('budget policies', () => {
  it('enforces max concurrent devin sessions', async () => {
    await rebuild(new FakeDevinBridge());
    const p = await createProject();
    const pol = await call('POST', '/api/usage/policies', {
      scope: 'devin_sessions', metric: 'sessions', maxValue: 1,
    });
    expect(pol.status).toBe(201);

    const t1 = await createTask(p.id);
    const t2 = await createTask(p.id);
    expect((await call('POST', `/api/tasks/${t1.id}/delegate`, { confirmed: true })).status).toBe(201);
    const second = await call('POST', `/api/tasks/${t2.id}/delegate`, { confirmed: true });
    expect(second.status).toBe(429);
    expect(second.body.code).toBe('BUDGET_EXCEEDED');
  });

  it('enforces a per-agent token budget on chat turns', async () => {
    providerOverride = new MeteredProvider();
    await rebuild(); // same dir — policies persist across rebuild
    const p = await createProject();
    await call('POST', '/api/usage/policies', {
      scope: 'agent', scopeId: 'research', metric: 'total_tokens', maxValue: 15,
    });
    const conv = (await call('POST', `/api/projects/${p.id}/conversations`,
      { agentId: 'research' })).body as { id: string };
    // First turn spends 20 actual tokens (> 15 cap but check is pre-spend).
    expect((await call('POST', `/api/conversations/${conv.id}/messages`,
      { content: 'go' })).status).toBe(201);
    // Second turn is refused — 20 already on the ledger vs a 15 cap.
    const res = await call('POST', `/api/conversations/${conv.id}/messages`,
      { content: 'again' });
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('BUDGET_EXCEEDED');
  });

  it('policy CRUD via the API', async () => {
    const created = await call('POST', '/api/usage/policies', {
      scope: 'project', scopeId: 'p1', metric: 'acus', maxValue: 10,
    });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    expect((await call('DELETE', `/api/usage/policies/${id}`)).status).toBe(204);
    expect((await call('DELETE', `/api/usage/policies/${id}`)).status).toBe(404);
  });
});
