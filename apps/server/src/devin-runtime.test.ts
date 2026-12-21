import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';
import { waitForRun } from './test-utils.js';
import type { FastifyInstance } from 'fastify';
import type { AgentRun, ExecutionSession, UsageRecord } from '@shos/shared';
import type { ExecutionBridge } from './runtime/exec/bridge.js';
import type { ExecConfig } from './config.js';

// Devin-agent-runtime — runs driven by real backend sessions:
// engine selection, session tagging/repo binding, per-agent ACU budgets,
// restart-resume, honest failure (never a silent demo swap).

interface CapturedDispatch {
  sessionId: string; title: string; instructions: string;
  repoSlug?: string | null; tags?: string[]; acuLimit?: number | null;
}

class CapturingDevinBridge implements ExecutionBridge {
  name = 'devin';
  isDemo = false;
  done = false;
  failDispatch = false;
  acus: number | null = 2;
  lastDispatch: CapturedDispatch | null = null;
  async dispatch(input: CapturedDispatch) {
    this.lastDispatch = input;
    if (this.failDispatch) throw new Error('devin api unreachable');
    return { dispatchId: `devin-${input.sessionId}`, runId: null,
      worktree: null, worktreeId: null };
  }
  async status() { return this.done ? 'done' as const : 'running' as const; }
  async collect() { return { output: '[devin] implemented + tests pass', diffSummary: 'pr/7' }; }
  async usage() { return { acus: this.acus }; }
  async stop() { return 'stopped' as const; }
}

const EXEC_DEVIN: ExecConfig = {
  backend: 'devin', orcaBin: 'orca', orcaAgent: 'codex', orcaRepo: '.',
  dispatchTimeoutMs: 5000, pollTimeoutMs: 50, runTimeoutMs: 10_000,
  verifyCommands: [], verifyTimeoutMs: 5000,
  devinApiKey: 'k', devinOrgId: 'o',
  devinBaseUrl: 'https://example.invalid', devinMaxAcu: 5,
};

let dir: string;
let app: FastifyInstance;
let bridge: CapturingDevinBridge;

function makeApp() {
  return buildApp(dir, { baseUrl: null, apiKey: null, model: null },
    undefined, { exec: EXEC_DEVIN, bridge });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shos-devinrt-'));
  bridge = new CapturingDevinBridge();
  app = makeApp();
  await app.ready();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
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
  return (await call('POST', '/api/projects', { name: 'Rt' })).body as { id: string };
}
async function repo(projectId: string) {
  await call('POST', `/api/projects/${projectId}/repositories`, {
    name: 'app', kind: 'git_remote', locator: 'acme/app',
  });
}
async function task(projectId: string, agent = 'builder', title = 'Implement feature') {
  return (await call('POST', `/api/projects/${projectId}/tasks`, {
    title, description: 'build it', assignedAgent: agent,
    acceptanceCriteria: ['tests pass'],
  })).body as { id: string };
}
async function usageRecords(projectId: string) {
  return ((await call('GET', `/api/projects/${projectId}/usage`)).body as {
    records: UsageRecord[];
  }).records;
}

describe('devin run engine', () => {
  it('a devin run creates a session tagged with agent/project/task on the right repo', async () => {
    const p = await project();
    await repo(p.id);
    const t = await task(p.id, 'builder');
    const run = (await call('POST', `/api/tasks/${t.id}/run`, {
      engine: 'devin', confirmed: true,
    })).body as AgentRun;
    expect(run.engine).toBe('devin');
    expect(run.provider).toBe('devin');
    expect(run.demo).toBe(false);

    const d = bridge.lastDispatch!;
    expect(d).toBeTruthy();
    expect(d.repoSlug).toBe('acme/app');
    expect(d.tags).toContain(`agent:builder`);
    expect(d.tags).toContain(`project:${p.id}`);
    expect(d.tags).toContain(`task:${t.id}`);
    // The agent's identity travels into the session — not a generic prompt.
    expect(d.instructions).toContain("agent 'builder'");
    expect(d.instructions).toContain('Implement feature');
    // The run is linked to its session for tracing + restart-resume.
    const sessions = (await call('GET', `/api/projects/${p.id}/executions`))
      .body as ExecutionSession[];
    expect(sessions).toHaveLength(1);
    const linked = (await call('GET', `/api/runs/${run.id}`)).body as AgentRun;
    expect(linked.executionSessionId).toBe(sessions[0].id);
  });

  it('session completion collects, lands the artifact, and records actual ACU to the agent', async () => {
    const p = await project();
    await repo(p.id);
    const t = await task(p.id, 'builder');
    const run = (await call('POST', `/api/tasks/${t.id}/run`, {
      engine: 'devin', confirmed: true,
    })).body as AgentRun;
    bridge.done = true;
    const finished = await waitForRun(app, run.id);
    expect(finished.status).toBe('completed');
    const after = (await call('GET', `/api/tasks/${t.id}`)).body as { status: string };
    expect(after.status).toBe('review'); // approval gate still applies
    // Actual ACU attributed to this agent — not estimated.
    const acus = (await usageRecords(p.id))
      .filter(r => r.kind === 'devin_acu' && r.agentId === 'builder');
    expect(acus).toHaveLength(1);
    expect(acus[0].units).toBe(2);
    expect(acus[0].metricSource).toBe('actual');
    // Collect ran once — re-collecting must not double-count.
    const sessions = (await call('GET', `/api/projects/${p.id}/executions`))
      .body as ExecutionSession[];
    await call('POST', `/api/executions/${sessions[0].id}/collect`);
    expect((await usageRecords(p.id))
      .filter(r => r.kind === 'devin_acu')).toHaveLength(1);
  });

  it('a per-agent ACU budget blocks the agent\'s run — other agents unaffected', async () => {
    const p = await project();
    await repo(p.id);
    await call('POST', '/api/usage/policies', {
      scope: 'agent', scopeId: 'builder', metric: 'acus', maxValue: 6,
      note: 'builder pilot budget',
    });
    // First run (cap 5 within headroom 6) consumes 2 actual ACU…
    const t1 = await task(p.id, 'builder', 'first');
    const run1 = (await call('POST', `/api/tasks/${t1.id}/run`, {
      engine: 'devin', confirmed: true,
    })).body as AgentRun;
    bridge.done = true;
    expect((await waitForRun(app, run1.id)).status).toBe('completed');
    // …leaving headroom 4 < the 5 ACU a session requests → the second
    // builder run is refused on budget, honestly, with no phantom spend.
    const t2 = await task(p.id, 'builder', 'second');
    const run2 = (await call('POST', `/api/tasks/${t2.id}/run`, {
      engine: 'devin', confirmed: true,
    })).body as AgentRun;
    const finished2 = await waitForRun(app, run2.id);
    expect(finished2.status).toBe('failed');
    expect(finished2.error).toContain('ACU budget');
    // …but a different agent with its own headroom still dispatches.
    const t3 = await task(p.id, 'evaluator', 'test it');
    const run3 = (await call('POST', `/api/tasks/${t3.id}/run`, {
      engine: 'devin', confirmed: true,
    })).body as AgentRun;
    expect((await waitForRun(app, run3.id)).status).toBe('completed');
  });

  it('a run linked to a live session survives a restart and finishes collecting', async () => {
    const p = await project();
    await repo(p.id);
    const t = await task(p.id, 'builder');
    const run = (await call('POST', `/api/tasks/${t.id}/run`, {
      engine: 'devin', confirmed: true,
    })).body as AgentRun;
    // Let dispatch land before the restart.
    await new Promise(r => setTimeout(r, 150));
    // Restart: the session is still 'running' externally — the run must
    // NOT be declared dead; resumeDetached re-attaches the driver.
    await rebuild();
    const midRun = (await call('GET', `/api/runs/${run.id}`)).body as AgentRun;
    expect(midRun.status).toBe('running');
    bridge.done = true;
    const finished = await waitForRun(app, run.id);
    expect(finished.status).toBe('completed');
    const after = (await call('GET', `/api/tasks/${t.id}`)).body as { status: string };
    expect(after.status).toBe('review');
  });

  it('devin api failure fails the run honestly — never a demo result', async () => {
    // The DevinBridge is registered (key+org present) but the API is
    // unreachable → the run is accepted, then fails AS a devin run.
    const p = await project();
    await repo(p.id);
    const t = await task(p.id, 'builder');
    bridge.failDispatch = true;
    const res = await call('POST', `/api/tasks/${t.id}/run`, {
      engine: 'devin', confirmed: true,
    });
    expect(res.status).toBe(202);
    const finished = await waitForRun(app, (res.body as AgentRun).id);
    expect(finished.status).toBe('failed');
    expect(finished.engine).toBe('devin');
    expect(finished.demo).toBe(false); // never silently re-labelled demo
  });

  it('an unknown engine name is a loud 400, not a silent engine swap', async () => {
    const p = await project();
    const t = await task(p.id, 'builder');
    const res = await call('POST', `/api/tasks/${t.id}/run`, { engine: 'hallucinated' });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('BAD_INPUT');
  });

  it('per-agent usage endpoint reports allocated / used / reserved / remaining', async () => {
    const p = await project();
    await repo(p.id);
    await call('POST', '/api/usage/policies', {
      scope: 'agent', scopeId: 'builder', metric: 'acus', maxValue: 30,
    });
    const t = await task(p.id, 'builder');
    const run = (await call('POST', `/api/tasks/${t.id}/run`, {
      engine: 'devin', confirmed: true,
    })).body as AgentRun;
    bridge.done = true;
    await waitForRun(app, run.id);
    const agents = (await call('GET', '/api/usage/agents')).body as {
      agentId: string; allocatedAcu: number | null; usedAcu: number;
      reservedAcu: number; remainingAcu: number | null;
      tasks: { completed: number; failed: number; running: number };
    }[];
    const builder = agents.find(a => a.agentId === 'builder')!;
    expect(builder.allocatedAcu).toBe(30);
    expect(builder.usedAcu).toBe(2);
    expect(builder.reservedAcu).toBe(0); // settled, not leaked
    expect(builder.remainingAcu).toBe(28);
    expect(builder.tasks.running).toBeGreaterThanOrEqual(0);
    // An agent with no policy reports null allocated/remaining — honest.
    const evaluator = agents.find(a => a.agentId === 'evaluator')!;
    expect(evaluator.allocatedAcu).toBeNull();
    expect(evaluator.remainingAcu).toBeNull();
  });
});
