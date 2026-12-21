import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { buildApp } from './app.js';
import { waitForRun } from './test-utils.js';
import { toolDefinitionsFor } from './runtime/tools.js';
import type { FastifyInstance } from 'fastify';
import type { Agent, AgentRun, AgentTask, Artifact } from '@shos/shared';

// node:sqlite via createRequire — same trick as db/database.ts so vitest can
// open the file directly for the migration-path test.
const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite') as {
  DatabaseSync: new (p: string) => import('node:sqlite').DatabaseSync;
};

let dir: string;
let app: FastifyInstance;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shos-dreamer-'));
  app = buildApp(dir);
  await app.ready();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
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

async function createProject(goal = 'help students find internships') {
  const res = await call('POST', '/api/projects', { name: 'DreamerP', goal });
  expect(res.status).toBe(201);
  return res.body as { id: string };
}

async function approvePendingTask(projectId: string, taskId: string) {
  const pending = (await call('GET', `/api/projects/${projectId}/approvals?status=pending`)).body as
    { id: string; taskId: string }[];
  const ap = pending.find(a => a.taskId === taskId);
  expect(ap).toBeTruthy();
  const res = await call('POST', `/api/approvals/${ap!.id}/decide`, { decision: 'approved' });
  expect(res.status).toBe(200);
}

describe('Dreamer roster', () => {
  it('seeds the updated roster with display names and deliverables', async () => {
    const agents = (await call('GET', '/api/agents')).body as Agent[];
    const byId = new Map(agents.map(a => [a.id, a]));
    expect(byId.get('research')?.name).toBe('Product Strategist');
    expect(byId.get('innovator')?.name).toBe('Innovation Researcher');
    expect(byId.get('architect')?.name).toBe('Solution Architect');
    expect(byId.get('builder')?.name).toBe('MVP Builder');
    expect(byId.get('evaluator')?.name).toBe('Critic / Jury Reviewer');
    // Builder honestly has no code-edit/shell — plans + typed delegation
    // + agent→agent handoffs (Phase 3, granted to the whole roster).
    expect(byId.get('builder')?.capabilities).toEqual(
      ['workspace.read', 'artifact.write', 'evidence.record', 'execution.delegate', 'handoff.create']);
  });

  it('migration v4 upgrades an existing database without touching legacy IDs', async () => {
    // Simulate a pre-v4 database: remove innovator + revert metadata, and
    // forget the migration so it re-runs on next open.
    await app.close();
    const db = new DatabaseSync(join(dir, 'solo-hackathon.db'));
    db.exec(`
      DELETE FROM agents WHERE id = 'innovator';
      UPDATE agents SET name = 'Research Agent', role = 'Research Analyst' WHERE id = 'research';
      DELETE FROM migrations WHERE version = 4;
    `);
    db.close();

    app = buildApp(dir);
    await app.ready();
    const agents = (await call('GET', '/api/agents')).body as Agent[];
    const byId = new Map(agents.map(a => [a.id, a]));
    expect(byId.get('innovator')).toBeTruthy();
    expect(byId.get('research')?.name).toBe('Product Strategist');
    // No duplicate agent rows.
    expect(agents.filter(a => a.id === 'innovator')).toHaveLength(1);
  });
});

describe('workspace skeleton', () => {
  it('seeds Dreamer directories and starter templates', async () => {
    const p = await createProject();
    const files = (await call('GET', `/api/projects/${p.id}/files`)).body as { path: string }[];
    const paths = files.map(f => f.path);
    for (const d of ['innovation', 'product', 'pitch', 'submission', 'implementation/tickets']) {
      expect(paths).toContain(d);
    }
    for (const t of ['problem-brief', 'solution-concept', 'mvp-build-plan', 'jury-review']) {
      expect(paths).toContain(`templates/${t}.md`);
    }
    const tpl = (await call('GET', `/api/projects/${p.id}/file?path=templates%2Fjury-review.md`)).body;
    expect(tpl.content).toContain('Scorecard');
  });
});

describe('POST /api/projects/:id/dreamer-kickoff', () => {
  it('creates the five-stage dependency chain with criteria', async () => {
    const p = await createProject('reduce food waste');
    const res = await call('POST', `/api/projects/${p.id}/dreamer-kickoff`, { goal: 'reduce food waste' });
    expect(res.status).toBe(201);
    expect(res.body.created).toBe(true);
    const tasks = res.body.tasks as AgentTask[];
    expect(tasks).toHaveLength(5);
    expect(tasks.map(t => t.assignedAgent)).toEqual([
      'research', 'innovator', 'architect', 'builder', 'evaluator',
    ]);
    for (const t of tasks) {
      expect(t.acceptanceCriteria.length).toBeGreaterThan(0);
      expect(t.description).toContain('[dreamer:');
      expect(t.description).toContain('reduce food waste');
    }
    // Ancestor dependencies: the critic gates on — and sees — all upstream work.
    expect(tasks[1].dependencies).toEqual([tasks[0].id]);
    expect(tasks[2].dependencies).toEqual([tasks[0].id, tasks[1].id]);
    expect(tasks[3].dependencies).toEqual([tasks[0].id, tasks[1].id, tasks[2].id]);
    expect(tasks[4].dependencies).toEqual([tasks[0].id, tasks[1].id, tasks[2].id, tasks[3].id]);
  });

  it('is idempotent — a repeated kickoff returns the existing workflow', async () => {
    const p = await createProject();
    const first = (await call('POST', `/api/projects/${p.id}/dreamer-kickoff`, {})).body;
    const again = await call('POST', `/api/projects/${p.id}/dreamer-kickoff`, { goal: 'different goal' });
    expect(again.status).toBe(200);
    expect(again.body.created).toBe(false);
    expect((again.body.tasks as AgentTask[]).map(t => t.id))
      .toEqual((first.tasks as AgentTask[]).map(t => t.id));
    const all = (await call('GET', `/api/projects/${p.id}/tasks`)).body as AgentTask[];
    expect(all.filter(t => t.description.includes('[dreamer:'))).toHaveLength(5);
  });

  it('returns 404 for an unknown project and 400 for a malformed body', async () => {
    const missing = await call('POST', '/api/projects/prj_missing/dreamer-kickoff', {});
    expect(missing.status).toBe(404);
    const p = await createProject();
    const bad = await call('POST', `/api/projects/${p.id}/dreamer-kickoff`, { goal: { nested: true } });
    expect(bad.status).toBe(400);
  });
});

describe('POST /api/projects/:id/run-next', () => {
  it('runs one ready task and respects the approval gate between stages', async () => {
    const p = await createProject();
    await call('POST', `/api/projects/${p.id}/dreamer-kickoff`, {});
    const tasks = (await call('GET', `/api/projects/${p.id}/tasks`)).body as AgentTask[];

    // First ready task runs → lands in review (approval gate opens).
    const accepted = (await call('POST', `/api/projects/${p.id}/run-next`)).body as AgentRun;
    const run = await waitForRun(app, accepted.id);
    expect(run.status).toBe('completed');
    expect(run.taskId).toBe(tasks[0].id);
    expect((await call('GET', `/api/tasks/${tasks[0].id}`)).body.status).toBe('review');

    // Gate: stage B is pending but stage A is not yet approved → NO_READY_TASK.
    const blocked = await call('POST', `/api/projects/${p.id}/run-next`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('NO_READY_TASK');

    // Approve stage A → run-next picks up stage B.
    await approvePendingTask(p.id, tasks[0].id);
    const accepted2 = (await call('POST', `/api/projects/${p.id}/run-next`)).body as AgentRun;
    const run2 = await waitForRun(app, accepted2.id);
    expect(run2.taskId).toBe(tasks[1].id);
    expect(run2.status).toBe('completed');
  });

  it('returns NO_READY_TASK on a project with nothing to run', async () => {
    const p = await createProject();
    const res = await call('POST', `/api/projects/${p.id}/run-next`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('NO_READY_TASK');
  });
});

describe('full Dreamer chain in demo mode', () => {
  it('feeds all upstream deliverables into the critic run context', async () => {
    const p = await createProject();
    await call('POST', `/api/projects/${p.id}/dreamer-kickoff`, {});
    const tasks = (await call('GET', `/api/projects/${p.id}/tasks`)).body as AgentTask[];

    for (const task of tasks) {
      const accepted = (await call('POST', `/api/tasks/${task.id}/run`)).body as AgentRun;
      const run = await waitForRun(app, accepted.id);
      expect(run.status).toBe('completed');
      await approvePendingTask(p.id, task.id);
    }

    // Each stage produced its mandated artifact.
    const arts = (await call('GET', `/api/projects/${p.id}/artifacts`)).body as Artifact[];
    const paths = arts.map(a => a.path);
    for (const expected of [
      'research/problem-brief.md',
      'innovation/solution-concept.md',
      'architecture/solution-architecture.md',
      'implementation/mvp-build-plan.md',
      'testing/jury-review.md',
    ]) {
      expect(paths).toContain(expected);
    }
    // Demo artifacts stay labelled synthetic.
    const brief = (await call('GET', `/api/artifacts/${arts.find(a => a.path === 'research/problem-brief.md')!.id}`)).body;
    expect(brief.content).toContain('DEMO MODE');

    // The critic's run context inlined all four upstream deliverables.
    const runs = (await call('GET', `/api/tasks/${tasks[4].id}/runs`)).body as AgentRun[];
    const detail = (await call('GET', `/api/runs/${runs[0].id}`)).body;
    const llmCall = detail.trace.steps.find((s: { kind: string }) => s.kind === 'llm_call');
    expect(llmCall.detail.relatedArtifacts).toBe(4);
  });
});

describe('tool allowlist', () => {
  it('exposes only typed tools — no shell/eval/exec', () => {
    const agent = {
      id: 'x', name: 'x', role: 'x', description: '',
      capabilities: ['workspace.read', 'artifact.write', 'evidence.record', 'code.edit', 'test.run',
        'logs.read', 'task.decompose', 'task.assign', 'review.verify', 'shell.exec', 'eval'],
      model: null, status: 'idle', currentTaskId: null, createdAt: '',
    } as Agent;
    expect(toolDefinitionsFor(agent).map(t => t.name)).toEqual([
      'workspace.list_files', 'workspace.read_file', 'artifact.write', 'evidence.record',
    ]);
    // Without the capability the tool is hidden entirely.
    const noEvidence = { ...agent, capabilities: ['workspace.read', 'artifact.write'] };
    expect(toolDefinitionsFor(noEvidence).map(t => t.name)).toEqual([
      'workspace.list_files', 'workspace.read_file', 'artifact.write',
    ]);
    // New capabilities map to their typed tools — still no shell.
    const full = { ...agent, capabilities: [...agent.capabilities, 'execution.delegate', 'research.web'] };
    expect(toolDefinitionsFor(full).map(t => t.name)).toEqual([
      'workspace.list_files', 'workspace.read_file', 'artifact.write', 'evidence.record',
      'execution.delegate', 'research.search', 'research.fetch',
    ]);
  });
});
