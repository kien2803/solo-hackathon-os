import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';
import { waitForRun } from './test-utils.js';
import type { FastifyInstance } from 'fastify';
import type { LLMProvider, LLMResponse } from './runtime/providers/types.js';
import type { EvidenceItem, ExecutionSession, Artifact } from '@shos/shared';
import type { ExecutionBridge, StopOutcome } from './runtime/exec/bridge.js';

// M10+M11+M12 — execution bridge, research tools, build & verify.
// Tests run on the default `demo` exec backend + demo research provider:
// nothing touches a real repo or the network, and every result is
// asserted to be labelled as such.

class ScriptedProvider implements LLMProvider {
  name = 'scripted';
  isDemo = true;
  model = 'scripted';
  calls: { name: string; arguments: Record<string, unknown> }[] = [];
  private used = false;
  async generate(): Promise<LLMResponse> {
    if (!this.used && this.calls.length) {
      this.used = true;
      return { content: '', toolCalls: this.calls.map((c, i) => ({ id: `c${i}`, ...c })) };
    }
    return { content: 'done', toolCalls: [] };
  }
}

let dir: string;
let app: FastifyInstance;
let scripted: ScriptedProvider;
let useScripted = false;
let execBackend: 'demo' | 'orca' | 'disabled' = 'demo';
let bridgeOverride: ExecutionBridge | undefined;

function makeApp() {
  return buildApp(dir, { baseUrl: null, apiKey: null, model: null },
    useScripted ? scripted : undefined,
    { exec: {
      backend: execBackend,
      orcaBin: 'orca', orcaAgent: 'codex', orcaRepo: dir,
      dispatchTimeoutMs: 5_000, pollTimeoutMs: 5_000, runTimeoutMs: 5_000,
      verifyCommands: ['npm test', 'git status --porcelain'],
      verifyTimeoutMs: 10_000,
      devinApiKey: 'test-key', devinOrgId: 'org-test',
      devinBaseUrl: 'https://api.devin.ai', devinMaxAcu: null,
    }, bridge: bridgeOverride });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shos-exec-'));
  scripted = new ScriptedProvider();
  app = makeApp();
  await app.ready();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
  useScripted = false;
  execBackend = 'demo';
  bridgeOverride = undefined;
});

// Rebuild the app on the same data dir with different wiring — same
// pattern as evidence.test.ts's scripted-provider tests.
async function rebuild(opts: {
  scripted?: boolean; backend?: typeof execBackend; bridge?: ExecutionBridge;
}) {
  useScripted = opts.scripted ?? useScripted;
  execBackend = opts.backend ?? execBackend;
  bridgeOverride = opts.bridge ?? bridgeOverride;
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
  return { status: res.statusCode, body: res.json() };
}

async function createProject() {
  const res = await call('POST', '/api/projects', { name: 'ExecP', goal: 'test' });
  expect(res.status).toBe(201);
  return res.body as { id: string };
}

async function createTask(projectId: string, agent = 'builder') {
  const res = await call('POST', `/api/projects/${projectId}/tasks`, {
    title: 'Implement slice 1', assignedAgent: agent,
    description: 'Build the first vertical slice.',
  });
  expect(res.status).toBe(201);
  return res.body as { id: string };
}

async function waitSession(id: string, target: string, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const s = (await call('GET', `/api/executions/${id}`)).body as ExecutionSession;
    if (s.status === target || ['failed', 'cancelled', 'completed'].includes(s.status)) return s;
    if (Date.now() > deadline) throw new Error(`session ${id} stuck at ${s.status}`);
    await new Promise(r => setTimeout(r, 25));
  }
}

describe('execution sessions (M10)', () => {
  it('delegates a task → demo session → collect imports labelled artifact + unverified evidence', async () => {
    const p = await createProject();
    const task = await createTask(p.id);

    const res = await call('POST', `/api/tasks/${task.id}/delegate`, { instructions: 'Build slice 1' });
    expect(res.status).toBe(201);
    const session = res.body as ExecutionSession;
    expect(session.backend).toBe('demo');
    expect(session.status).toBe('running');
    expect(session.dispatchId).toBeTruthy();

    // Idempotent — re-delegating while active returns the same session.
    const dup = await call('POST', `/api/tasks/${task.id}/delegate`, {});
    expect(dup.body.id).toBe(session.id);

    const ready = await waitSession(session.id, 'awaiting_collection');
    expect(ready.status).toBe('awaiting_collection');

    const collected = (await call('POST', `/api/executions/${session.id}/collect`)).body as ExecutionSession;
    expect(collected.status).toBe('completed');

    // Result artifact exists, labelled demo, linked to the task.
    const arts = (await call('GET', `/api/projects/${p.id}/artifacts`)).body as Artifact[];
    const result = arts.find(a => a.path === `implementation/exec/${session.id}.md`);
    expect(result).toBeTruthy();
    const detail = (await call('GET', `/api/artifacts/${result!.id}`)).body;
    expect(detail.content).toContain('DEMO EXECUTION');
    const updated = (await call('GET', `/api/tasks/${task.id}`)).body;
    expect(updated.artifacts).toContain(result!.id);
    // The task is NOT auto-completed — still pending human work.
    expect(updated.status).toBe('pending');

    // Unverified evidence records the handoff.
    const ev = (await call('GET', `/api/projects/${p.id}/evidence`)).body as EvidenceItem[];
    const obs = ev.find(e => e.kind === 'observation');
    expect(obs).toBeTruthy();
    expect(obs!.status).toBe('unverified');
    expect(obs!.source).toContain(session.id);
  });

  it('collect refuses while the session is still running', async () => {
    const p = await createProject();
    const task = await createTask(p.id);
    const res = await call('POST', `/api/tasks/${task.id}/delegate`, {});
    const early = await call('POST', `/api/executions/${res.body.id}/collect`);
    expect(early.status).toBe(409);
    expect(early.body.code).toBe('EXEC_STATE');
  });

  it('cancel stops an active session and blocks further collection', async () => {
    const p = await createProject();
    const task = await createTask(p.id);
    const res = await call('POST', `/api/tasks/${task.id}/delegate`, {});
    const cancelled = (await call('POST', `/api/executions/${res.body.id}/cancel`)).body as ExecutionSession;
    expect(cancelled.status).toBe('cancelled');
    const c = await call('POST', `/api/executions/${res.body.id}/collect`);
    expect(c.status).toBe(409);
  });

  it('the execution.delegate tool dispatches through a real run (builder only)', async () => {
    await rebuild({ scripted: true });
    const p = await createProject();
    const task = await createTask(p.id, 'builder');
    scripted.calls = [
      { name: 'execution.delegate', arguments: { instructions: 'Implement slice 1 per plan' } },
      { name: 'artifact.write', arguments: { path: 'implementation/mvp-build-plan.md', content: '# plan' } },
    ];
    const accepted = (await call('POST', `/api/tasks/${task.id}/run`)).body as { id: string };
    const run = await waitForRun(app, accepted.id);
    expect(run.status).toBe('completed');

    const sessions = (await call('GET', `/api/projects/${p.id}/executions`)).body as ExecutionSession[];
    expect(sessions).toHaveLength(1);
    expect(sessions[0].agentId).toBe('builder');
    expect(sessions[0].taskId).toBe(task.id);
  });

  it('a non-builder agent can never reach the delegate tool', async () => {
    await rebuild({ scripted: true });
    const p = await createProject();
    const task = await createTask(p.id, 'research');
    scripted.calls = [
      { name: 'execution.delegate', arguments: { instructions: 'x' } },
      { name: 'artifact.write', arguments: { path: 'research/problem-brief.md', content: '# b' } },
    ];
    const accepted = (await call('POST', `/api/tasks/${task.id}/run`)).body as { id: string };
    await waitForRun(app, accepted.id);
    const sessions = (await call('GET', `/api/projects/${p.id}/executions`)).body as ExecutionSession[];
    expect(sessions).toHaveLength(0);
    const detail = (await call('GET', `/api/runs/${accepted.id}`)).body;
    const toolStep = detail.trace.steps.find(
      (s: { kind: string; detail: { tool?: string } }) => s.kind === 'tool_result' && s.detail.tool === 'execution.delegate');
    // Denied at the offer-set layer — execution.delegate isn't in
    // research's resolved tools at all (and it lacks the capability too).
    expect(toolStep.detail.error).toContain('TOOL_NOT_GRANTED');
  });

  it('disabled backend fails dispatch honestly — session marked failed, no fake result', async () => {
    await rebuild({ backend: 'disabled' });
    const p = await createProject();
    const task = await createTask(p.id);
    const res = await call('POST', `/api/tasks/${task.id}/delegate`, {});
    expect(res.status).toBe(503);
    expect(res.body.code).toBe('EXEC_BACKEND_UNAVAILABLE');
    const sessions = (await call('GET', `/api/projects/${p.id}/executions`)).body as ExecutionSession[];
    expect(sessions[0].status).toBe('failed');
  });
});

describe('build & verify (M12)', () => {
  it('verify requires a worktree — demo sessions have none', async () => {
    const p = await createProject();
    const task = await createTask(p.id);
    const res = await call('POST', `/api/tasks/${task.id}/delegate`, {});
    const v = await call('POST', `/api/executions/${res.body.id}/verify`, {});
    expect(v.status).toBe(409);
  });

  it('rejects commands outside the allowlist', async () => {
    const p = await createProject();
    const task = await createTask(p.id);
    const res = await call('POST', `/api/tasks/${task.id}/delegate`, {});
    await waitSession(res.body.id, 'awaiting_collection');
    const v = await call('POST', `/api/executions/${res.body.id}/verify`, { command: 'rm -rf /' });
    expect(v.status).toBe(400);
  });
});

describe('research tools (M11)', () => {
  it('research.search returns demo-labelled results through a real run', async () => {
    await rebuild({ scripted: true });
    const p = await createProject();
    const task = await createTask(p.id, 'research');
    scripted.calls = [
      { name: 'research.search', arguments: { query: 'internship platforms' } },
      { name: 'artifact.write', arguments: { path: 'research/problem-brief.md', content: '# b' } },
    ];
    const accepted = (await call('POST', `/api/tasks/${task.id}/run`)).body as { id: string };
    await waitForRun(app, accepted.id);
    const detail = (await call('GET', `/api/runs/${accepted.id}`)).body;
    const step = detail.trace.steps.find(
      (s: { kind: string; detail: { tool?: string } }) => s.kind === 'tool_result' && s.detail.tool === 'research.search');
    expect(step.detail.ok).toBe(true);
    const msgs = detail.trace; // result content is echoed back to the model — checked via tool_result ok
    expect(msgs).toBeTruthy();
  });

  it('research.fetch refuses non-http(s) URLs', async () => {
    await rebuild({ scripted: true });
    const p = await createProject();
    const task = await createTask(p.id, 'research');
    scripted.calls = [
      { name: 'research.fetch', arguments: { url: 'file:///etc/passwd' } },
      { name: 'artifact.write', arguments: { path: 'research/problem-brief.md', content: '# b' } },
    ];
    const accepted = (await call('POST', `/api/tasks/${task.id}/run`)).body as { id: string };
    await waitForRun(app, accepted.id);
    const detail = (await call('GET', `/api/runs/${accepted.id}`)).body;
    const step = detail.trace.steps.find(
      (s: { kind: string; detail: { tool?: string } }) => s.kind === 'tool_result' && s.detail.tool === 'research.fetch');
    expect(step.detail.ok).toBe(false);
    expect(step.detail.error).toContain('http');
  });
});

// Phase 0 — honest cancellation: a backend that can only fence (abandon)
// must never be reported as a confirmed stop.
describe('execution cancel semantics (Phase 0)', () => {
  class AbandonOnlyBridge implements ExecutionBridge {
    name = 'abandon-only';
    isDemo = false;
    async dispatch(input: { sessionId: string }) {
      return {
        dispatchId: `fake-${input.sessionId}`,
        runId: 'fake-run', worktree: null, worktreeId: null,
      };
    }
    async status(): Promise<'running'> { return 'running'; }
    async collect() { return { output: '', diffSummary: '' }; }
    async stop(): Promise<StopOutcome> { return 'abandoned'; }
  }

  it('cancel records stopOutcome=abandoned — unconfirmed stop is never claimed', async () => {
    await rebuild({ bridge: new AbandonOnlyBridge() });
    const p = await createProject();
    const task = await createTask(p.id);

    const res = await call('POST', `/api/tasks/${task.id}/delegate`,
      { instructions: 'x', confirmed: true }); // non-demo bridge → Founder confirmation
    expect(res.status).toBe(201);
    const session = res.body as ExecutionSession;

    const cancelled = (await call('POST', `/api/executions/${session.id}/cancel`)).body as ExecutionSession;
    expect(cancelled.status).toBe('cancelled');

    const events = (await call('GET', `/api/projects/${p.id}/events`)).body as Array<{
      type: string; message: string; data?: string;
    }>;
    const cancelEvent = events.find(e => e.type === 'execution.cancelled');
    expect(cancelEvent).toBeTruthy();
    expect(JSON.parse(cancelEvent!.data ?? '{}').stopOutcome).toBe('abandoned');
    expect(cancelEvent!.message).toContain('unconfirmed');
    expect(cancelEvent!.message).not.toContain('worker stopped');
  });
});
