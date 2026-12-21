import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';

let dir: string;
let app: FastifyInstance;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shos-test-'));
  app = buildApp(dir);
});

afterEach(async () => {
  await app.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function createProject(name = 'Demo Project') {
  const res = await app.inject({
    method: 'POST', url: '/api/projects',
    payload: { name, description: 'd', goal: 'g' },
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; name: string };
}

async function createTask(projectId: string, title: string, extra: object = {}) {
  const res = await app.inject({
    method: 'POST', url: `/api/projects/${projectId}/tasks`,
    payload: { title, ...extra },
  });
  expect(res.statusCode).toBe(201);
  return res.json() as { id: string; status: string };
}

async function transition(taskId: string, to: string) {
  return app.inject({
    method: 'POST', url: `/api/tasks/${taskId}/status`,
    payload: { to },
  });
}

describe('projects', () => {
  it('creates a project and seeds its workspace', async () => {
    const p = await createProject();
    expect(p.name).toBe('Demo Project');

    const files = (await app.inject({ url: `/api/projects/${p.id}/files` })).json() as { path: string; kind: string }[];
    const paths = files.map(f => f.path);
    expect(paths).toContain('project/overview.md');
    expect(paths).toContain('project/goals.md');
    expect(paths).toContain('research');
    expect(paths).toContain('architecture/adr');
    expect(paths).toContain('logs/agent-traces');
  });

  it('rejects project without a name', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/projects', payload: {} });
    expect(res.statusCode).toBe(400);
  });
});

describe('agents', () => {
  it('seeds the seven-agent Dreamer team', async () => {
    const agents = (await app.inject({ url: '/api/agents' })).json() as { id: string }[];
    expect(agents.map(a => a.id)).toEqual([
      'orchestrator', 'research', 'innovator', 'architect', 'builder', 'evaluator', 'debugger',
    ]);
  });
});

describe('task status machine', () => {
  it('walks pending → in_progress → review', async () => {
    const p = await createProject();
    const t = await createTask(p.id, 'T1');
    expect((await transition(t.id, 'in_progress')).statusCode).toBe(200);
    expect((await transition(t.id, 'review')).statusCode).toBe(200);
    const task = (await app.inject({ url: `/api/tasks/${t.id}` })).json();
    expect(task.status).toBe('review');
  });

  it('rejects invalid transitions (no self-completion)', async () => {
    const p = await createProject();
    const t = await createTask(p.id, 'T1');
    const res = await transition(t.id, 'completed');
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('INVALID_TRANSITION');
  });
});

describe('dependency gate', () => {
  it('blocks starting a task until dependencies are completed', async () => {
    const p = await createProject();
    const a = await createTask(p.id, 'A');
    const b = await createTask(p.id, 'B', { dependencies: [a.id] });

    const blocked = await transition(b.id, 'in_progress');
    expect(blocked.statusCode).toBe(409);
    expect(blocked.json().code).toBe('DEPENDENCIES_NOT_MET');
    expect(blocked.json().details[0].id).toBe(a.id);

    // Complete A through the full review gate.
    await transition(a.id, 'in_progress');
    await transition(a.id, 'review');
    const approvals = (await app.inject({
      url: `/api/projects/${p.id}/approvals?status=pending`,
    })).json() as { id: string; taskId: string }[];
    const ap = approvals.find(x => x.taskId === a.id)!;
    await app.inject({
      method: 'POST', url: `/api/approvals/${ap.id}/decide`,
      payload: { decision: 'approved' },
    });

    expect((await transition(b.id, 'in_progress')).statusCode).toBe(200);
  });

  it('rejects a whitespace-only title on update', async () => {
    const p = await createProject();
    const t = await createTask(p.id, 'T1');
    const res = await app.inject({
      method: 'PATCH', url: `/api/tasks/${t.id}`,
      payload: { title: '   ' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('BAD_INPUT');
  });

  it('rejects dependency cycles', async () => {
    const p = await createProject();
    const a = await createTask(p.id, 'A');
    const b = await createTask(p.id, 'B', { dependencies: [a.id] });
    const res = await app.inject({
      method: 'PATCH', url: `/api/tasks/${a.id}`,
      payload: { dependencies: [b.id] },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('DEPENDENCY_CYCLE');
  });
});

describe('approval workflow', () => {
  it('cannot complete directly from review — the approval gate is the only path', async () => {
    const p = await createProject();
    const t = await createTask(p.id, 'Gated');
    await transition(t.id, 'in_progress');
    await transition(t.id, 'review');
    const res = await transition(t.id, 'completed');
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('INVALID_TRANSITION');
  });

  it('review creates approval; approve → completed; reject → in_progress', async () => {
    const p = await createProject();
    const t = await createTask(p.id, 'Review me', {
      acceptanceCriteria: ['works', 'tested'],
    });
    await transition(t.id, 'in_progress');
    await transition(t.id, 'review');

    const pending = (await app.inject({
      url: `/api/projects/${p.id}/approvals?status=pending`,
    })).json() as { id: string; type: string }[];
    expect(pending).toHaveLength(1);
    expect(pending[0].type).toBe('task_review');

    // Reject → back to in_progress.
    await app.inject({
      method: 'POST', url: `/api/approvals/${pending[0].id}/decide`,
      payload: { decision: 'rejected', resolution: 'not yet' },
    });
    expect((await app.inject({ url: `/api/tasks/${t.id}` })).json().status)
      .toBe('in_progress');

    // Re-submit, approve → completed.
    await transition(t.id, 'review');
    const pending2 = (await app.inject({
      url: `/api/projects/${p.id}/approvals?status=pending`,
    })).json() as { id: string }[];
    await app.inject({
      method: 'POST', url: `/api/approvals/${pending2[0].id}/decide`,
      payload: { decision: 'approved' },
    });
    expect((await app.inject({ url: `/api/tasks/${t.id}` })).json().status)
      .toBe('completed');

    // Phase 9: retrying the SAME decision is idempotent (returns the
    // resolved approval); a DIFFERENT decision is still a conflict.
    const again = await app.inject({
      method: 'POST', url: `/api/approvals/${pending2[0].id}/decide`,
      payload: { decision: 'approved' },
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().status).toBe('approved');
    const flip = await app.inject({
      method: 'POST', url: `/api/approvals/${pending2[0].id}/decide`,
      payload: { decision: 'rejected' },
    });
    expect(flip.statusCode).toBe(409);
  });
});

describe('artifacts', () => {
  it('creates artifact + workspace file, versions on update', async () => {
    const p = await createProject();
    const res = await app.inject({
      method: 'POST', url: `/api/projects/${p.id}/artifacts`,
      payload: {
        path: 'research/research-report.md',
        name: 'Research Report', content: '# v1\n',
      },
    });
    expect(res.statusCode).toBe(201);
    const a = res.json() as { id: string; version: number; type: string };
    expect(a.type).toBe('markdown');
    expect(a.version).toBe(1);

    const read = (await app.inject({ url: `/api/artifacts/${a.id}` })).json();
    expect(read.content).toBe('# v1\n');

    await app.inject({
      method: 'PUT', url: `/api/artifacts/${a.id}/content`,
      payload: { content: '# v2\n', note: 'revised' },
    });
    const versions = (await app.inject({ url: `/api/artifacts/${a.id}/versions` })).json();
    expect(versions).toHaveLength(2);
    expect((await app.inject({ url: `/api/artifacts/${a.id}` })).json().version).toBe(2);
  });

  it('rejects duplicate artifact paths in a project', async () => {
    const p = await createProject();
    await app.inject({
      method: 'POST', url: `/api/projects/${p.id}/artifacts`,
      payload: { path: 'research/r.md', content: 'x' },
    });
    const dup = await app.inject({
      method: 'POST', url: `/api/projects/${p.id}/artifacts`,
      payload: { path: 'research/r.md' },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().code).toBe('PATH_TAKEN');
  });

  it('requires content when registering a path whose file already exists', async () => {
    const p = await createProject();
    // project/overview.md is seeded — registering it with no content must
    // not silently truncate the file.
    const res = await app.inject({
      method: 'POST', url: `/api/projects/${p.id}/artifacts`,
      payload: { path: 'project/overview.md' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('CONTENT_REQUIRED');
    const file = (await app.inject({
      url: `/api/projects/${p.id}/file?path=project/overview.md`,
    })).json() as { content: string };
    expect(file.content).toContain('Demo Project');

    const ok = await app.inject({
      method: 'POST', url: `/api/projects/${p.id}/artifacts`,
      payload: { path: 'project/overview.md', content: '# adopted\n' },
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json().version).toBe(1);
  });

  it('normalizes artifact paths — ./x, backslashes and // share one row', async () => {
    const p = await createProject();
    const res = await app.inject({
      method: 'POST', url: `/api/projects/${p.id}/artifacts`,
      payload: { path: './research/r.md', content: 'x' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().path).toBe('research/r.md');
    const dup = await app.inject({
      method: 'POST', url: `/api/projects/${p.id}/artifacts`,
      payload: { path: 'research\\r.md', content: 'x' },
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().code).toBe('PATH_TAKEN');
  });
});

describe('workspace boundary', () => {
  it('rejects path escapes', async () => {
    const p = await createProject();
    const res = await app.inject({
      url: `/api/projects/${p.id}/file?path=${encodeURIComponent('../../secrets.txt')}`,
    });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('PATH_ESCAPE');
  });

  it('returns 400 when the path query param is missing', async () => {
    const p = await createProject();
    const res = await app.inject({ url: `/api/projects/${p.id}/file` });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('BAD_INPUT');
  });
});

describe('events', () => {
  it('records an audit trail for the whole lifecycle', async () => {
    const p = await createProject();
    const t = await createTask(p.id, 'Tracked');
    await transition(t.id, 'in_progress');

    const taskEvents = (await app.inject({ url: `/api/tasks/${t.id}/events` })).json() as { type: string }[];
    expect(taskEvents.map(e => e.type)).toEqual(['task.created', 'task.status_changed']);

    const projectEvents = (await app.inject({ url: `/api/projects/${p.id}/events` })).json() as { type: string }[];
    expect(projectEvents.map(e => e.type)).toContain('project.created');
  });
});
