import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';
import { waitForRun } from './test-utils.js';
import type { FastifyInstance } from 'fastify';
import type { ExecutionSession, AgentTask, UsageRecord } from '@shos/shared';
import type { ExecutionBridge } from './runtime/exec/bridge.js';
import type { LLMProvider, LLMResponse } from './runtime/providers/types.js';
import type { ExecConfig } from './config.js';

// Phase 9 — state & recovery: idempotent collect/decide, transactions,
// agent concurrency, restart reconciliation.

class FakeDevinBridge implements ExecutionBridge {
  name = 'devin';
  isDemo = false;
  done = false;
  async dispatch(input: { sessionId: string }) {
    return { dispatchId: `devin-${input.sessionId}`, runId: null,
      worktree: null, worktreeId: null };
  }
  async status() { return this.done ? 'done' as const : 'running' as const; }
  async collect() { return { output: '[devin] done', diffSummary: 'pr/1' }; }
  async usage() { return { acus: 2 }; }
  async stop() { return 'stopped' as const; }
}

// Provider that parks until released — keeps a run 'running' across a
// simulated restart.
class GatedProvider implements LLMProvider {
  name = 'gated';
  isDemo = false;
  model = 'gated-1';
  private gates: (() => void)[] = [];
  async generate(): Promise<LLMResponse> {
    await new Promise<void>((resolve) => { this.gates.push(resolve); });
    return { content: 'done', toolCalls: [] };
  }
  releaseAll() { this.gates.forEach(r => r()); this.gates = []; }
}

const EXEC_DEVIN: ExecConfig = {
  backend: 'devin', orcaBin: 'orca', orcaAgent: 'codex', orcaRepo: '.',
  dispatchTimeoutMs: 5000, pollTimeoutMs: 5000, runTimeoutMs: 5000,
  verifyCommands: [], verifyTimeoutMs: 5000,
  devinApiKey: 'k', devinOrgId: 'o',
  devinBaseUrl: 'https://example.invalid', devinMaxAcu: null,
};

let dir: string;
let app: FastifyInstance;
let provider: LLMProvider | undefined;
let bridge: ExecutionBridge | undefined;

function makeApp() {
  return buildApp(dir, { baseUrl: null, apiKey: null, model: null },
    provider, { exec: EXEC_DEVIN, ...(bridge ? { bridge } : {}) });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shos-rec-'));
  app = makeApp();
  await app.ready();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
  provider = undefined;
  bridge = undefined;
});

async function rebuild() {
  await app.close();
  app = makeApp();
  await app.ready();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await app.inject({
    method: method as 'GET',
    url: path,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}

async function project() {
  return (await call('POST', '/api/projects', { name: 'Rec' })).body as { id: string };
}
async function task(projectId: string, agent = 'builder') {
  return (await call('POST', `/api/projects/${projectId}/tasks`, {
    title: 'T', assignedAgent: agent,
  })).body as { id: string };
}
// Devin sessions must be bound to a registered git_remote repo — the gate
// rejects delegations without one.
async function registerRepo(projectId: string) {
  await call('POST', `/api/projects/${projectId}/repositories`, {
    name: 'app', kind: 'git_remote', locator: 'acme/app',
  });
}

describe('restart reconciliation', () => {
  it('fails stale running runs and frees working agents on boot', async () => {
    provider = new GatedProvider();
    await rebuild();
    const p = await project();
    const t = await task(p.id, 'research');
    const run = (await call('POST', `/api/tasks/${t.id}/run`, { engine: 'llm' }))
      .body as { id: string };
    // Wait until the run record is live and the loop is parked in the gate.
    await new Promise(r => setTimeout(r, 150));
    const agents = (await call('GET', '/api/agents')).body as { id: string; status: string }[];
    expect(agents.find(a => a.id === 'research')?.status).toBe('working');

    // Simulate restart: close without finishing the run, reopen same dir.
    provider = undefined; // new app uses demo provider
    await rebuild();

    const after = (await call('GET', `/api/runs/${run.id}`)).body as {
      status: string; error: string;
    };
    expect(after.status).toBe('failed');
    expect(after.error).toContain('restart');
    const agents2 = (await call('GET', '/api/agents')).body as { id: string; status: string }[];
    expect(agents2.find(a => a.id === 'research')?.status).toBe('idle');
    // Task stays in_progress — re-runnable, not silently failed.
    const tAfter = (await call('GET', `/api/tasks/${t.id}`)).body as { status: string };
    expect(tAfter.status).toBe('in_progress');
  });

  it('notes pending execution sessions on boot without guessing their state', async () => {
    bridge = new FakeDevinBridge();
    await rebuild();
    const p = await project();
    await registerRepo(p.id);
    const t = await task(p.id);
    const s = (await call('POST', `/api/tasks/${t.id}/delegate`, { confirmed: true }))
      .body as ExecutionSession;
    await rebuild(); // restart while session is 'running'
    const after = (await call('GET', `/api/executions/${s.id}`)).body as ExecutionSession;
    // Left for refresh — not declared dead, not declared done.
    expect(['running', 'awaiting_collection']).toContain(after.status);
  });
});

describe('agent concurrency', () => {
  it('refuses a second concurrent run for the same agent', async () => {
    provider = new GatedProvider();
    await rebuild();
    const p = await project();
    const t1 = await task(p.id, 'research');
    const t2 = await task(p.id, 'research');
    await call('POST', `/api/tasks/${t1.id}/run`, { engine: 'llm' });
    await new Promise(r => setTimeout(r, 150)); // let the run park in the gate
    const second = await call('POST', `/api/tasks/${t2.id}/run`, { engine: 'llm' });
    expect(second.status).toBe(409);
    expect(second.body.code).toBe('AGENT_BUSY');
    (provider as GatedProvider).releaseAll();
  });
});

describe('idempotent decide', () => {
  it('retrying the same decision returns the approval, not an error', async () => {
    const p = await project();
    const dec = (await call('POST', `/api/projects/${p.id}/decompose`,
      { goal: 'g' })).body as { approval: { id: string } };
    const first = await call('POST', `/api/approvals/${dec.approval.id}/decide`,
      { decision: 'approved' });
    expect(first.status).toBe(200);
    const tasksAfterFirst = (await call('GET', `/api/projects/${p.id}/tasks`))
      .body as AgentTask[];
    const retry = await call('POST', `/api/approvals/${dec.approval.id}/decide`,
      { decision: 'approved' });
    expect(retry.status).toBe(200);
    expect(retry.body.status).toBe('approved');
    // No double materialization — task count unchanged.
    const tasksAfterRetry = (await call('GET', `/api/projects/${p.id}/tasks`))
      .body as AgentTask[];
    expect(tasksAfterRetry.length).toBe(tasksAfterFirst.length);
    // A different decision is still a real conflict.
    const conflict = await call('POST', `/api/approvals/${dec.approval.id}/decide`,
      { decision: 'rejected' });
    expect(conflict.status).toBe(409);
  });
});

describe('idempotent collect', () => {
  it('double-collect produces one artifact, one evidence, one ACU row', async () => {
    bridge = new FakeDevinBridge();
    await rebuild();
    const p = await project();
    await registerRepo(p.id);
    const t = await task(p.id);
    const s = (await call('POST', `/api/tasks/${t.id}/delegate`, { confirmed: true }))
      .body as ExecutionSession;
    (bridge as FakeDevinBridge).done = true;
    await call('GET', `/api/executions/${s.id}`); // refresh → awaiting_collection
    expect((await call('POST', `/api/executions/${s.id}/collect`)).status).toBe(200);
    expect((await call('POST', `/api/executions/${s.id}/collect`)).status).toBe(200);

    const arts = (await call('GET', `/api/projects/${p.id}/artifacts`))
      .body as { path: string }[];
    expect(arts.filter(a => a.path === `implementation/exec/${s.id}.md`).length).toBe(1);
    const ev = (await call('GET', `/api/projects/${p.id}/evidence`))
      .body as { source: string }[];
    expect(ev.filter(e => e.source.includes(s.id)).length).toBe(1);
    const u = (await call('GET', `/api/projects/${p.id}/usage`))
      .body as { records: UsageRecord[] };
    expect(u.records.filter(r => r.kind === 'devin_acu').length).toBe(1);
  });
});

describe('run lifecycle after restart', () => {
  it('a task with an interrupted run can be run again', async () => {
    provider = new GatedProvider();
    await rebuild();
    const p = await project();
    const t = await task(p.id, 'research');
    await call('POST', `/api/tasks/${t.id}/run`, { engine: 'llm' });
    await new Promise(r => setTimeout(r, 150));
    provider = undefined;
    await rebuild(); // reconcile marks the run failed
    const run2 = (await call('POST', `/api/tasks/${t.id}/run`, { engine: 'llm' }))
      .body as { id: string };
    expect(run2.id).toBeTruthy();
    const finished = await waitForRun(app, run2.id);
    expect(['completed', 'failed']).toContain(finished.status);
  });
});
