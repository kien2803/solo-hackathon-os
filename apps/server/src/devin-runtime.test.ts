import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';
import { waitForRun } from './test-utils.js';
import type { FastifyInstance } from 'fastify';
import type { AgentRun, ExecutionSession, UsageRecord } from '@shos/shared';
import type { ExecutionBridge, RemoteInfo, CollectedResult } from './runtime/exec/bridge.js';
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
  /** Simulates a remote-reported failure (e.g. suspended:out_of_quota). */
  failRemote = false;
  remoteInfoResult: RemoteInfo = {};
  collectResult: CollectedResult = {
    output: '[devin] implemented + tests pass', diffSummary: 'pr/7',
  };
  acus: number | null = 2;
  /** What stop() reports — 'abandoned' simulates an unconfirmed remote stop. */
  stopResult: 'stopped' | 'abandoned' = 'stopped';
  lastDispatch: CapturedDispatch | null = null;
  async dispatch(input: CapturedDispatch) {
    this.lastDispatch = input;
    if (this.failDispatch) throw new Error('devin api unreachable');
    return { dispatchId: `devin-${input.sessionId}`, runId: null,
      worktree: null, worktreeId: null };
  }
  async status() {
    return this.failRemote ? 'failed' as const
      : this.done ? 'done' as const : 'running' as const;
  }
  async remoteInfo() { return this.remoteInfoResult; }
  async collect() { return this.collectResult; }
  async usage() { return { acus: this.acus }; }
  async stop() { return this.stopResult; }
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

  it('a project filter reports the project split — budget figures stay cross-project', async () => {
    const p1 = await project();
    const p2 = await project();
    await repo(p1.id);
    await repo(p2.id);
    await call('POST', '/api/usage/policies', {
      scope: 'agent', scopeId: 'builder', metric: 'acus', maxValue: 30,
    });
    // Spend 2 ACU in p1 — the agent's enforced budget is agent-scoped.
    const t = await task(p1.id, 'builder');
    const run = (await call('POST', `/api/tasks/${t.id}/run`, {
      engine: 'devin', confirmed: true,
    })).body as AgentRun;
    bridge.done = true;
    await waitForRun(app, run.id);
    const agents = (await call('GET', `/api/usage/agents?project=${p2.id}`)).body as {
      agentId: string; usedAcu: number; projectUsedAcu?: number;
      remainingAcu: number | null;
    }[];
    const builder = agents.find(a => a.agentId === 'builder')!;
    // Cross-project enforced figure (the budget guard's number)…
    expect(builder.usedAcu).toBe(2);
    expect(builder.remainingAcu).toBe(28);
    // …with the project-only share alongside, never conflated.
    expect(builder.projectUsedAcu).toBe(0);
  });

  it('a cancelled-but-unconfirmed session keeps polling until the remote settles', async () => {
    const p = await project();
    await repo(p.id);
    const t = await task(p.id, 'builder');
    const run = (await call('POST', `/api/tasks/${t.id}/run`, {
      engine: 'devin', confirmed: true,
    })).body as AgentRun;
    // Let the dispatch land before cancelling.
    await new Promise(r => setTimeout(r, 150));
    const sessions = (await call('GET', `/api/projects/${p.id}/executions`))
      .body as ExecutionSession[];
    const sid = sessions[0].id;

    // Stop is unconfirmed → honestly 'abandoned', session stays
    // remote-pending, and spend-so-far is settled now.
    bridge.stopResult = 'abandoned';
    const cancelled = (await call('POST', `/api/executions/${sid}/cancel`))
      .body as ExecutionSession;
    expect(cancelled.status).toBe('cancelled');
    expect(cancelled.stopOutcome).toBe('abandoned');
    expect(cancelled.remotePending).toBe(true);
    await waitForRun(app, run.id); // run ends failed on the cancelled session

    // Budget protection while the remote may still run: the cap's
    // un-spent remainder (5 reserved − 2 confirmed) stays held — a fresh
    // delegation cannot re-spend headroom a live remote can consume.
    const midAgents = (await call('GET', '/api/usage/agents')).body as {
      agentId: string; usedAcu: number; reservedAcu: number;
    }[];
    const bMid = midAgents.find(a => a.agentId === 'builder')!;
    expect(bMid.usedAcu).toBe(2);
    expect(bMid.reservedAcu).toBe(3);

    // The remote keeps "running" — refresh leaves the flag set.
    const still = (await call('GET', `/api/executions/${sid}`))
      .body as ExecutionSession;
    expect(still.remotePending).toBe(true);

    // Remote reaches terminal later having consumed MORE ACU — a delta
    // row corrects the earlier figure (append-only, never rewritten).
    bridge.acus = 4;
    bridge.done = true;
    const settled = (await call('GET', `/api/executions/${sid}`))
      .body as ExecutionSession;
    expect(settled.remotePending).toBe(false);
    // The residual hold is released at remote settle — used grows to the
    // final 4 via an append-only delta row.
    const endAgents = (await call('GET', '/api/usage/agents')).body as {
      agentId: string; usedAcu: number; reservedAcu: number;
    }[];
    const bEnd = endAgents.find(a => a.agentId === 'builder')!;
    expect(bEnd.usedAcu).toBe(4);
    expect(bEnd.reservedAcu).toBe(0);
    const acus = (await usageRecords(p.id))
      .filter(r => r.kind === 'devin_acu' && r.executionSessionId === sid);
    expect(acus.reduce((n, r) => n + (r.units ?? 0), 0)).toBe(4);
    expect(acus.every(r => r.metricSource === 'actual')).toBe(true);
    // The audit trail records the remote settle.
    const events = (await call('GET', `/api/projects/${p.id}/events`)).body as {
      type: string;
    }[];
    expect(events.some(e => e.type === 'execution.remote_settled')).toBe(true);
  });

  it('ACU settles on the done transition — no leaked hold if collect never comes', async () => {
    const p = await project();
    await repo(p.id);
    await call('POST', '/api/usage/policies', {
      scope: 'project', scopeId: p.id, metric: 'acus', maxValue: 7,
    });
    const t = await task(p.id, 'builder');
    // Drive the session via delegate() so no run auto-collects it.
    const s = (await call('POST', `/api/tasks/${t.id}/delegate`, {
      confirmed: true, backend: 'devin',
    })).body as ExecutionSession;
    // The 5-ACU cap is held: a second delegation under the same budget
    // is refused while session 1 is in flight.
    const t2 = await task(p.id, 'builder');
    const blocked = await call('POST', `/api/tasks/${t2.id}/delegate`, {
      confirmed: true, backend: 'devin',
    });
    expect(blocked.status).toBe(429);
    // Remote finishes — a bare refresh must settle: actual ACU recorded
    // and the hold released, BEFORE anyone collects the result.
    bridge.done = true;
    const done = (await call('GET', `/api/executions/${s.id}`))
      .body as ExecutionSession;
    expect(done.status).toBe('awaiting_collection');
    const acus = (await usageRecords(p.id))
      .filter(r => r.kind === 'devin_acu' && r.executionSessionId === s.id);
    expect(acus).toHaveLength(1);
    expect(acus[0].units).toBe(2);
    expect(acus[0].metricSource).toBe('actual');
    // Hold released at settle → the second delegation now fits
    // (2 used + 5 requested ≤ 7).
    const again = await call('POST', `/api/tasks/${t2.id}/delegate`, {
      confirmed: true, backend: 'devin',
    });
    expect(again.status).toBe(201);
  });

  it('a poll error fails the run honestly — no stranded running run', async () => {
    const p = await project();
    await repo(p.id);
    const t = await task(p.id, 'builder');
    const run = (await call('POST', `/api/tasks/${t.id}/run`, {
      engine: 'devin', confirmed: true,
    })).body as AgentRun;
    await new Promise(r => setTimeout(r, 150));
    // The backend lookup starts throwing — the run must fail, not hang.
    bridge.status = async () => { throw new Error('devin api exploded'); };
    const finished = await waitForRun(app, run.id);
    expect(finished.status).toBe('failed');
    expect(finished.error).toContain('poll failed');
    const after = (await call('GET', `/api/tasks/${t.id}`)).body as { status: string };
    expect(after.status).toBe('failed');
  });

  it('a remote failure records WHY — status_detail lands on the session', async () => {
    // The session dies remotely (suspended:out_of_quota). Before R1 the
    // session recorded 'failed' with an empty summary — the founder had
    // to inspect Devin by hand to learn the reason.
    const p = await project();
    await repo(p.id);
    const t = await task(p.id, 'builder');
    const run = (await call('POST', `/api/tasks/${t.id}/run`, {
      engine: 'devin', confirmed: true,
    })).body as AgentRun;
    await new Promise(r => setTimeout(r, 100));
    bridge.remoteInfoResult = { statusDetail: 'suspended:out_of_quota' };
    bridge.failRemote = true;
    const finished = await waitForRun(app, run.id);
    expect(finished.status).toBe('failed');
    const s = ((await call('GET', `/api/projects/${p.id}/executions`))
      .body as ExecutionSession[])[0];
    expect(s.status).toBe('failed');
    expect(s.remoteStatusDetail).toBe('suspended:out_of_quota');
    expect(s.resultSummary).toContain('out_of_quota');
    const after = (await call('GET', `/api/tasks/${t.id}`)).body as { status: string };
    expect(after.status).toBe('failed');
  });

  it('collect persists PRs and the real unified diff as an artifact', async () => {
    const p = await project();
    await repo(p.id);
    const t = await task(p.id, 'builder');
    bridge.collectResult = {
      output: '[devin] opened PR #7',
      diffSummary: 'Pull requests:\nhttps://github.com/acme/app/pull/7 — OPEN · +10/-2 · 3 file(s)',
      pullRequests: [{
        url: 'https://github.com/acme/app/pull/7', state: 'OPEN',
        title: 'stage B', additions: 10, deletions: 2, changedFiles: 3,
      }],
      diffText: 'diff --git a/x.ts b/x.ts\n+const x = 1;\n',
    };
    const run = (await call('POST', `/api/tasks/${t.id}/run`, {
      engine: 'devin', confirmed: true,
    })).body as AgentRun;
    bridge.done = true;
    expect((await waitForRun(app, run.id)).status).toBe('completed');
    const s = ((await call('GET', `/api/projects/${p.id}/executions`))
      .body as ExecutionSession[])[0];
    expect(s.status).toBe('completed');
    expect(s.pullRequests).toHaveLength(1);
    expect(s.pullRequests[0].state).toBe('OPEN');
    // The full patch lands as its own artifact next to the result doc.
    const arts = ((await call('GET', `/api/projects/${p.id}/artifacts`))
      .body as { path: string }[]).map(a => a.path);
    expect(arts).toContain(`implementation/exec/${s.id}.diff`);
  });
});
