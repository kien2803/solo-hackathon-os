import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';
import type { FastifyInstance } from 'fastify';
import type { LLMProvider, LLMResponse } from './runtime/providers/types.js';
import type { Advisory, ApprovalRequest, AgentTask, Artifact } from '@shos/shared';
import { rollupCheckStatus } from './runtime/exec/devin.js';

// Roadmap V2 — R2 (agent intelligence), R3 (professional workspace),
// R4 (autonomous operations). Each feature keeps the Founder gate:
// verdicts are advisory, advisories are suggestions, nothing self-executes.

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

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shos-rm-'));
  provider = new StubProvider();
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
    method: method as 'GET',
    url: path,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });
  return { status: res.statusCode, body: res.json() };
}

async function createProject(goal = 'ship a demo') {
  const res = await call('POST', '/api/projects', { name: 'RmP', goal });
  expect(res.status).toBe(201);
  return res.body as { id: string };
}

// ── R2: richer decomposition ────────────────────────────────────────────────
describe('R2 — decompose sees roster lanes + existing work', () => {
  it('proposal rationale is carried into the approval description', async () => {
    const p = await createProject();
    provider.next = JSON.stringify({
      tasks: [
        { title: 'Investigate the problem', description: 'd', agent: 'research',
          dependencies: [], acceptanceCriteria: ['brief exists'],
          rationale: 'problem truth must come before solutions' },
        { title: 'Draft concepts', description: 'd', agent: 'innovator',
          dependencies: [0], acceptanceCriteria: ['3 concepts'],
          rationale: 'needs the validated problem first' },
      ],
    });
    const res = await call('POST', `/api/projects/${p.id}/decompose`, { goal: 'g' });
    expect(res.status).toBe(201);
    const approval = res.body.approval as ApprovalRequest;
    expect(approval.description).toContain('problem truth must come before solutions');
  });

  it('rationale survives plan materialization into task descriptions', async () => {
    const p = await createProject();
    provider.next = JSON.stringify({
      tasks: [
        { title: 'Research', description: 'd', agent: 'research', dependencies: [],
          acceptanceCriteria: ['done'], rationale: 'why this first' },
      ],
    });
    const res = await call('POST', `/api/projects/${p.id}/decompose`, { goal: 'g' });
    const approval = res.body.approval as ApprovalRequest;
    await call('POST', `/api/approvals/${approval.id}/decide`, { decision: 'approved' });
    const tasks = (await call('GET', `/api/projects/${p.id}/tasks`)).body as AgentTask[];
    expect(tasks).toHaveLength(1);
    expect(tasks[0].description).toContain('Why: why this first');
  });

  it('a plan without rationale still validates (advisory field)', async () => {
    const p = await createProject();
    provider.next = JSON.stringify({
      tasks: [{ title: 'T', description: 'd', agent: 'research', dependencies: [],
        acceptanceCriteria: ['x'] }],
    });
    const res = await call('POST', `/api/projects/${p.id}/decompose`, { goal: 'g' });
    expect(res.status).toBe(201);
  });
});

// ── R2: evaluator quality review ────────────────────────────────────────────
describe('R2 — POST /api/tasks/:id/quality-review', () => {
  it('rejects when the task has no linked artifacts', async () => {
    const p = await createProject();
    const t = (await call('POST', `/api/projects/${p.id}/tasks`,
      { title: 'X', assignedAgent: 'builder' })).body as AgentTask;
    const res = await call('POST', `/api/tasks/${t.id}/quality-review`);
    expect(res.status).toBe(409);
  });

  it('scores real artifact content, records evidence + board note', async () => {
    const p = await createProject();
    const t = (await call('POST', `/api/projects/${p.id}/tasks`, {
      title: 'Build plan', assignedAgent: 'builder',
      acceptanceCriteria: ['plan exists', 'slices are ordered'],
    })).body as AgentTask;
    const art = (await call('POST', `/api/projects/${p.id}/artifacts`, {
      path: 'implementation/mvp-build-plan.md', name: 'Plan',
      content: '# Plan\nSlice 1 then Slice 2', sourceTaskId: t.id,
    })).body as Artifact;
    // linkArtifact is internal — the artifact's sourceTaskId links it.
    provider.next = JSON.stringify({
      score: 4,
      criteria: [
        { criterion: 'plan exists', verdict: 'met', note: 'plan present' },
        { criterion: 'slices are ordered', verdict: 'met', note: 'sequential' },
      ],
      weaknesses: ['no edge cases listed'],
      recommendation: 'approve', summary: 'Solid plan, minor gap.',
    });
    const res = await call('POST', `/api/tasks/${t.id}/quality-review`);
    expect(res.status).toBe(200);
    const verdict = res.body.verdict;
    expect(verdict.score).toBe(4);
    expect(verdict.recommendation).toBe('approve');
    expect(verdict.criteria).toHaveLength(2);

    const ev = (await call('GET', `/api/projects/${p.id}/evidence`)).body as
      Array<{ statement: string; createdBy: string; status: string }>;
    const rec = ev.find(e => e.statement.includes('score 4/5'));
    expect(rec).toBeTruthy();
    expect(rec!.createdBy).toBe('agent:evaluator');
    expect(rec!.status).toBe('unverified'); // advisory — never auto-verified

    const board = (await call('GET', `/api/projects/${p.id}/team`)).body as
      Array<{ actor: string; content: string }>;
    expect(board.some(m => m.actor === 'agent:evaluator'
      && m.content.includes('Quality review'))).toBe(true);
  });

  it('rejects malformed verdict JSON loudly (BAD_EVAL)', async () => {
    const p = await createProject();
    const t = (await call('POST', `/api/projects/${p.id}/tasks`,
      { title: 'X', assignedAgent: 'builder' })).body as AgentTask;
    await call('POST', `/api/projects/${p.id}/artifacts`, {
      path: 'implementation/x.md', content: 'x', sourceTaskId: t.id });
    provider.next = 'not json at all';
    const res = await call('POST', `/api/tasks/${t.id}/quality-review`);
    expect(res.status).toBe(502);
  });
});

// ── R4: advisor scan + broadcast ────────────────────────────────────────────
describe('R4 — advisories', () => {
  it('empty project reports nothing', async () => {
    const p = await createProject();
    const res = await call('GET', `/api/projects/${p.id}/advisories`);
    expect(res.status).toBe(200);
    expect(res.body.advisories).toEqual([]);
  });

  it('detects ready work, pending approvals and failed tasks', async () => {
    const p = await createProject();
    // ready task (no deps, pending)
    await call('POST', `/api/projects/${p.id}/tasks`,
      { title: 'Ready work', assignedAgent: 'builder' });
    // failed task
    const t2 = (await call('POST', `/api/projects/${p.id}/tasks`,
      { title: 'Broken work', assignedAgent: 'builder' })).body as AgentTask;
    await call('POST', `/api/tasks/${t2.id}/status`, { to: 'in_progress' });
    await call('POST', `/api/tasks/${t2.id}/status`, { to: 'failed' });

    const res = await call('GET', `/api/projects/${p.id}/advisories`);
    const kinds = (res.body.advisories as Advisory[]).map(a => a.kind);
    expect(kinds).toContain('ready_task');
    expect(kinds).toContain('failed_task');
  });

  it('does not call human-assigned work "ready to run" — matches run-next', async () => {
    const p = await createProject();
    await call('POST', `/api/projects/${p.id}/tasks`,
      { title: 'Founder homework', assignedAgent: 'human' });
    const res = await call('GET', `/api/projects/${p.id}/advisories`);
    const kinds = (res.body.advisories as Advisory[]).map(a => a.kind);
    expect(kinds).not.toContain('ready_task');
  });

  it('broadcast posts to the board once — second call is a no-op', async () => {
    const p = await createProject();
    const t = (await call('POST', `/api/projects/${p.id}/tasks`,
      { title: 'Broken', assignedAgent: 'builder' })).body as AgentTask;
    await call('POST', `/api/tasks/${t.id}/status`, { to: 'in_progress' });
    await call('POST', `/api/tasks/${t.id}/status`, { to: 'failed' });

    const first = await call('POST', `/api/projects/${p.id}/advisories/broadcast`);
    expect(first.body.posted).toBe(true);
    const second = await call('POST', `/api/projects/${p.id}/advisories/broadcast`);
    expect(second.body.posted).toBe(false);

    const board = (await call('GET', `/api/projects/${p.id}/team`)).body as
      Array<{ actor: string; content: string; refs: { eventType?: string } }>;
    const broadcasts = board.filter(m => m.refs.eventType === 'advisor.broadcast');
    expect(broadcasts).toHaveLength(1);
    expect(broadcasts[0].actor).toBe('agent:orchestrator');
    expect(broadcasts[0].content).toContain('Advisor scan');
  });

  it('advisories never mutate state — scan is a pure read', async () => {
    const p = await createProject();
    const t = (await call('POST', `/api/projects/${p.id}/tasks`,
      { title: 'X', assignedAgent: 'builder' })).body as AgentTask;
    await call('GET', `/api/projects/${p.id}/advisories`);
    const after = (await call('GET', `/api/tasks/${t.id}`)).body as AgentTask;
    expect(after.status).toBe('pending'); // unchanged
  });
});

// ── R3: diff endpoint ───────────────────────────────────────────────────────
describe('R3 — GET /api/executions/:id/diff', () => {
  it('404s honestly when no diff artifact exists', async () => {
    const p = await createProject();
    const t = (await call('POST', `/api/projects/${p.id}/tasks`,
      { title: 'X', assignedAgent: 'builder' })).body as AgentTask;
    // dispatch a demo session so the row exists
    const s = (await call('POST', `/api/tasks/${t.id}/delegate`,
      { backend: 'demo' })).body as { id: string };
    const res = await call('GET', `/api/executions/${s.id}/diff`);
    expect(res.status).toBe(404);
  });
});

// ── R3: PR CI rollup — both gh entry shapes collapse correctly ──────────────
describe('R3 — rollupCheckStatus', () => {
  it('StatusContext entries read `state`', () => {
    expect(rollupCheckStatus([{ state: 'SUCCESS' }])).toBe('SUCCESS');
    expect(rollupCheckStatus([{ state: 'FAILURE' }])).toBe('FAILURE');
    expect(rollupCheckStatus([{ state: 'PENDING' }])).toBe('PENDING');
  });
  it('CheckRun entries read conclusion/status', () => {
    expect(rollupCheckStatus([{ status: 'COMPLETED', conclusion: 'SUCCESS' }])).toBe('SUCCESS');
    expect(rollupCheckStatus([{ status: 'COMPLETED', conclusion: 'FAILURE' }])).toBe('FAILURE');
    expect(rollupCheckStatus([{ status: 'IN_PROGRESS' }])).toBe('PENDING');
    expect(rollupCheckStatus([{ status: 'QUEUED' }])).toBe('PENDING');
  });
  it('worst-wins across mixed shapes; skipped/neutral are effectively green', () => {
    expect(rollupCheckStatus([
      { state: 'SUCCESS' }, { status: 'COMPLETED', conclusion: 'FAILURE' },
    ])).toBe('FAILURE');
    expect(rollupCheckStatus([
      { status: 'COMPLETED', conclusion: 'NEUTRAL' },
      { status: 'COMPLETED', conclusion: 'SKIPPED' },
      { state: 'SUCCESS' },
    ])).toBe('SUCCESS');
    expect(rollupCheckStatus([])).toBe('');
  });
});
