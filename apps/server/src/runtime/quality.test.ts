import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../app.js';
import { waitForRun } from '../test-utils.js';
import type { FastifyInstance } from 'fastify';
import type { LLMProvider } from './providers/types.js';

// A provider that always throws — exercises failure detection, retry bounds
// and escalation through the real API surface.
class FailingProvider implements LLMProvider {
  name = 'failing-stub';
  isDemo = true;
  model = 'stub';
  calls = 0;
  async generate(): Promise<never> {
    this.calls++;
    throw new Error('provider exploded');
  }
}

let dir: string;
let provider: FailingProvider;
let app: FastifyInstance;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shos-quality-'));
  provider = new FailingProvider();
  app = buildApp(dir, { baseUrl: null, apiKey: null, model: null }, provider);
  await app.ready();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

async function call(method: string, path: string, body?: unknown) {
  const res = await app.inject({
    method: method as 'GET',
    url: path,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return { status: res.statusCode, body: res.json() as any };
}

async function setupTask() {
  const proj = (await call('POST', '/api/projects', { name: 'QP', goal: 'q' })).body;
  const task = (await call('POST', `/api/projects/${proj.id}/tasks`, {
    title: 'doomed task', assignedAgent: 'builder',
  })).body;
  return { proj, task };
}

describe('M4 quality system', () => {
  it('marks the task failed when a run fails, with the run + trace as evidence', async () => {
    const { task } = await setupTask();
    const accepted = (await call('POST', `/api/tasks/${task.id}/run`)).body;
    const run = await waitForRun(app, accepted.id);
    expect(run.status).toBe('failed');
    // Provider error detail is masked in run records (see B5) — the raw
    // 'provider exploded' stays in the server log.
    expect(run.error).toContain('LLM provider request failed');
    expect(run.error).not.toContain('provider exploded');
    expect(run.tracePath).toBeTruthy();

    const t = (await call('GET', `/api/tasks/${task.id}`)).body;
    expect(t.status).toBe('failed');
  });

  it('allows bounded retries then refuses (RETRY_EXHAUSTED)', async () => {
    const { task } = await setupTask();
    for (let i = 0; i < 3; i++) {
      const res = await call('POST', `/api/tasks/${task.id}/run`);
      expect(res.status).toBe(202);
      expect((await waitForRun(app, res.body.id)).status).toBe('failed');
    }
    const res = await call('POST', `/api/tasks/${task.id}/run`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('RETRY_EXHAUSTED');
  });

  it('escalates a failed run to the Debugger with evidence', async () => {
    const { proj, task } = await setupTask();
    const accepted = (await call('POST', `/api/tasks/${task.id}/run`)).body;
    const run = await waitForRun(app, accepted.id);
    const res = await call('POST', `/api/runs/${run.id}/escalate`);
    expect(res.status).toBe(201);
    expect(res.body.assignedAgent).toBe('debugger');
    expect(res.body.title).toContain('Debug:');
    expect(res.body.description).toContain(run.id);
    expect(res.body.description).toContain(run.error);
    expect(res.body.description).toContain(run.tracePath);
    expect(res.body.projectId).toBe(proj.id);

    // Idempotent — a second escalate returns the same debug task.
    const again = await call('POST', `/api/runs/${run.id}/escalate`);
    expect(again.body.id).toBe(res.body.id);
  });

  it('refuses to escalate a non-failed run', async () => {
    // Run against a fresh app with the demo provider → completed run.
    const goodDir = mkdtempSync(join(tmpdir(), 'shos-good-'));
    const good = buildApp(goodDir);
    try {
      await good.ready();
      const p = (await good.inject({ method: 'POST', url: '/api/projects',
        payload: JSON.stringify({ name: 'G' }), headers: { 'content-type': 'application/json' } })).json() as { id: string };
      const t = (await good.inject({ method: 'POST', url: `/api/projects/${p.id}/tasks`,
        payload: JSON.stringify({ title: 'ok', assignedAgent: 'research' }),
        headers: { 'content-type': 'application/json' } })).json() as { id: string };
      const r = (await good.inject({ method: 'POST', url: `/api/tasks/${t.id}/run` }))
        .json() as { id: string };
      await waitForRun(good, r.id);
      const res = await good.inject({ method: 'POST', url: `/api/runs/${r.id}/escalate` });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { code: string }).code).toBe('NOT_FAILED');
    } finally {
      await good.close();
      rmSync(goodDir, { recursive: true, force: true });
    }
  });
});
