import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';
import { waitForRun } from './test-utils.js';
import type { FastifyInstance } from 'fastify';
import type { LLMProvider, LLMResponse } from './runtime/providers/types.js';
import type { AgentRun, AgentTask, ApprovalRequest, Artifact } from '@shos/shared';

// A provider whose next generate() returns canned content — drives plan
// validation paths through the real API surface.
class StubProvider implements LLMProvider {
  name = 'stub';
  isDemo = true;
  model = 'stub';
  next = '';
  async generate(): Promise<LLMResponse> {
    return { content: this.next, toolCalls: [] };
  }
}

let dir: string;
let provider: StubProvider;
let app: FastifyInstance;
// Demo provider for tests that run the engine end-to-end.
let useDemo = true;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shos-orch-'));
  provider = new StubProvider();
  app = buildApp(dir, { baseUrl: null, apiKey: null, model: null }, useDemo ? undefined : provider);
  await app.ready();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
  useDemo = true;
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await app.inject({
    method: method as 'GET',
    url: path,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });
  return { status: res.statusCode, body: res.json() };
}

async function createProject(goal = 'ship an ai study buddy') {
  const res = await call('POST', '/api/projects', { name: 'OrchP', goal });
  expect(res.status).toBe(201);
  return res.body as { id: string };
}

async function approveTask(projectId: string, taskId: string) {
  const pending = (await call('GET', `/api/projects/${projectId}/approvals?status=pending`)).body as
    ApprovalRequest[];
  const ap = pending.find(a => a.taskId === taskId);
  expect(ap).toBeTruthy();
  await call('POST', `/api/approvals/${ap!.id}/decide`, { decision: 'approved' });
}

describe('POST /api/projects/:id/decompose', () => {
  it('creates a plan_proposal approval and no tasks', async () => {
    const p = await createProject('teach kids to code');
    const res = await call('POST', `/api/projects/${p.id}/decompose`, { goal: 'teach kids to code' });
    expect(res.status).toBe(201);
    const { approval, plan } = res.body as { approval: ApprovalRequest; plan: { tasks: { title: string }[] } };
    expect(approval.type).toBe('plan_proposal');
    expect(approval.status).toBe('pending');
    expect(approval.requestedBy).toBe('agent:orchestrator');
    expect(approval.description).toContain('DEMO');
    expect(plan.tasks).toHaveLength(3);
    // Nothing materialized yet.
    const tasks = (await call('GET', `/api/projects/${p.id}/tasks`)).body as AgentTask[];
    expect(tasks).toHaveLength(0);
  });

  it('materializes the graph only on human approval', async () => {
    const p = await createProject();
    const { approval, plan } = (await call('POST', `/api/projects/${p.id}/decompose`, {})).body;
    const res = await call('POST', `/api/approvals/${approval.id}/decide`, { decision: 'approved' });
    expect(res.status).toBe(200);
    const tasks = (await call('GET', `/api/projects/${p.id}/tasks`)).body as AgentTask[];
    expect(tasks).toHaveLength(plan.tasks.length);
    expect(tasks.map(t => t.assignedAgent)).toEqual(plan.tasks.map((t: { agent: string }) => t.agent));
    // Index deps mapped to real ids; every task has criteria.
    expect(tasks[1].dependencies).toEqual([tasks[0].id]);
    expect(tasks[2].dependencies).toEqual([tasks[0].id, tasks[1].id]);
    for (const t of tasks) expect(t.acceptanceCriteria.length).toBeGreaterThan(0);
    expect(tasks[0].description).toContain('proposed by orchestrator');
  });

  it('proposes a valid plan even for a very long goal — titles stay in bounds', async () => {
    // The demo provider echoes the goal inside each proposed title; an
    // unclamped echo overruns MAX_TITLE_CHARS → BAD_PLAN (regression).
    const longGoal = 'Build a realistic MVP: ' + 'detailed requirements '.repeat(30);
    const p = await createProject(longGoal);
    const res = await call('POST', `/api/projects/${p.id}/decompose`, { goal: longGoal });
    expect(res.status).toBe(201);
    for (const t of (res.body.plan.tasks as { title: string }[])) {
      expect(t.title.length).toBeLessThanOrEqual(200);
    }
  });

  it('is idempotent for a pending proposal on the same goal', async () => {
    const p = await createProject('same goal');
    const first = (await call('POST', `/api/projects/${p.id}/decompose`, { goal: 'same goal' })).body;
    const second = (await call('POST', `/api/projects/${p.id}/decompose`, { goal: 'same goal' })).body;
    expect(second.approval.id).toBe(first.approval.id);
    // Only one pending plan_proposal exists — approving it can't double-materialize.
    const approvals = (await call('GET', `/api/projects/${p.id}/approvals?status=pending`)).body as
      ApprovalRequest[];
    expect(approvals.filter(a => a.type === 'plan_proposal')).toHaveLength(1);
    // A different goal still gets its own proposal.
    const other = (await call('POST', `/api/projects/${p.id}/decompose`, { goal: 'other goal' })).body;
    expect(other.approval.id).not.toBe(first.approval.id);
  });

  it('accepts a task routed to "human" — the prompt instructs that', async () => {
    useDemo = false;
    await app.close();
    app = buildApp(dir, { baseUrl: null, apiKey: null, model: null }, provider);
    await app.ready();
    provider.next = JSON.stringify({ tasks: [
      { title: 'Get organizer API key', agent: 'human', dependencies: [], acceptanceCriteria: ['key in hand'] },
      { title: 'Research problem', agent: 'research', dependencies: [], acceptanceCriteria: ['brief exists'] },
    ] });
    const p = await createProject();
    const res = await call('POST', `/api/projects/${p.id}/decompose`, {});
    expect(res.status).toBe(201);
    const { approval } = res.body;
    await call('POST', `/api/approvals/${approval.id}/decide`, { decision: 'approved' });
    const tasks = (await call('GET', `/api/projects/${p.id}/tasks`)).body as AgentTask[];
    expect(tasks[0].assignedAgent).toBe('human');
  });

  it('does not create tasks when the proposal is rejected', async () => {
    const p = await createProject();
    const { approval } = (await call('POST', `/api/projects/${p.id}/decompose`, {})).body;
    await call('POST', `/api/approvals/${approval.id}/decide`, {
      decision: 'rejected', resolution: 'wrong scope',
    });
    const tasks = (await call('GET', `/api/projects/${p.id}/tasks`)).body as AgentTask[];
    expect(tasks).toHaveLength(0);
  });

  it('rejects invalid proposals without creating an approval', async () => {
    useDemo = false;
    // Rebuild the app with the stub provider for this test.
    await app.close();
    app = buildApp(dir, { baseUrl: null, apiKey: null, model: null }, provider);
    await app.ready();

    const cases: [string, string][] = [
      ['not json at all', 'BAD_PLAN'],
      [JSON.stringify({ tasks: [{ title: 'x', agent: 'ghost', dependencies: [], acceptanceCriteria: ['c'] }] }), 'BAD_PLAN'],
      [JSON.stringify({ tasks: [
        { title: 'a', agent: 'research', dependencies: [1], acceptanceCriteria: ['c'] },
        { title: 'b', agent: 'builder', dependencies: [], acceptanceCriteria: ['c'] },
      ] }), 'BAD_PLAN'],
      [JSON.stringify({ tasks: [{ title: 'a', agent: 'research', dependencies: [], acceptanceCriteria: [] }] }), 'BAD_PLAN'],
    ];
    for (const [content, code] of cases) {
      provider.next = content;
      const res = await call('POST', `/api/projects/${(await createProject()).id}/decompose`, {});
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(code);
    }
    const approvals = (await call('GET', `/api/projects/${(await createProject()).id}/approvals`)).body;
    expect(approvals).toHaveLength(0);
  });
});

describe('orchestrator-proposed plan end-to-end', () => {
  it('proposes → approves → runs every stage → progress report', async () => {
    const p = await createProject('help devs prep talks');
    const { approval } = (await call('POST', `/api/projects/${p.id}/decompose`, {})).body;
    await call('POST', `/api/approvals/${approval.id}/decide`, { decision: 'approved' });
    const tasks = (await call('GET', `/api/projects/${p.id}/tasks`)).body as AgentTask[];
    expect(tasks).toHaveLength(3);

    // Human drives the plan: run-next + approve per stage.
    for (const task of tasks) {
      const accepted = (await call('POST', `/api/projects/${p.id}/run-next`)).body as AgentRun;
      const run = await waitForRun(app, accepted.id);
      expect(run.status).toBe('completed');
      expect(run.taskId).toBe(task.id);
      expect(run.tracePath).toBeTruthy(); // trace evidence exists
      await approveTask(p.id, task.id);
    }
    const done = (await call('GET', `/api/projects/${p.id}/tasks`)).body as AgentTask[];
    expect(done.every(t => t.status === 'completed')).toBe(true);

    const report = (await call('POST', `/api/projects/${p.id}/progress-report`)).body as
      { artifact: Artifact; report: string };
    expect(report.artifact.path).toBe('reports/progress-report.md');
    expect(report.report).toContain('3 completed');
    expect(report.report).toContain('DEMO MODE');
  });
});

describe('POST /api/projects/:id/progress-report', () => {
  it('writes the orchestrator artifact and versions on regeneration', async () => {
    const p = await createProject();
    const a = (await call('POST', `/api/projects/${p.id}/tasks`, {
      title: 'A', assignedAgent: 'research', acceptanceCriteria: ['c'],
    })).body as { id: string };
    // B depends on A → the report must label it blocked.
    (await call('POST', `/api/projects/${p.id}/tasks`, {
      title: 'B', assignedAgent: 'builder', dependencies: [a.id], acceptanceCriteria: ['c'],
    })).body;

    const first = (await call('POST', `/api/projects/${p.id}/progress-report`)).body;
    expect(first.artifact.version).toBe(1);
    expect(first.report).toContain('**Blocked:** B');
    expect(first.report).toContain('2 total');
    const second = (await call('POST', `/api/projects/${p.id}/progress-report`)).body;
    expect(second.artifact.id).toBe(first.artifact.id);
    expect(second.artifact.version).toBe(2);
  });
});
