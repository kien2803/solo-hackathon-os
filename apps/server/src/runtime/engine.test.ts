import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../app.js';
import { waitForRun } from '../test-utils.js';
import type { FastifyInstance } from 'fastify';
import type { LLMProvider, LLMResponse } from './providers/types.js';

let dir: string;
let app: FastifyInstance;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shos-runtime-'));
  app = buildApp(dir);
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

async function setupTask(agentId = 'research') {
  const proj = (await call('POST', '/api/projects', { name: 'RunP', goal: 'test runs' })).body;
  const task = (await call('POST', `/api/projects/${proj.id}/tasks`, {
    title: 'Research the problem', assignedAgent: agentId,
    acceptanceCriteria: ['report written'],
  })).body;
  return { proj, task };
}

describe('GET /api/runtime/provider', () => {
  it('reports demo mode when no LLM env configured', async () => {
    const res = await call('GET', '/api/runtime/provider');
    expect(res.status).toBe(200);
    expect(res.body.demo).toBe(true);
    expect(res.body.name).toBe('demo');
  });
});

describe('POST /api/tasks/:id/run', () => {
  it('runs an agent end-to-end: artifacts written, run recorded, task → review', async () => {
    const { proj, task } = await setupTask();
    const res = await call('POST', `/api/tasks/${task.id}/run`);
    expect(res.status).toBe(202);

    // Runs are async: the response is the accepted record, the loop
    // finishes in the background — wait for the terminal state.
    const run = await waitForRun(app, res.body.id);
    expect(run.status).toBe('completed');
    expect(run.demo).toBe(true);
    expect(run.provider).toBe('demo');
    expect(run.artifactsWritten).toBe(1);
    expect(run.iterations).toBeGreaterThanOrEqual(2);
    expect(run.agentId).toBe('research');

    // Deliverable actually exists in the workspace + registry
    const arts = (await call('GET', `/api/projects/${proj.id}/artifacts`)).body;
    expect(arts).toHaveLength(1);
    expect(arts[0].path).toBe('research/problem-brief.md');
    const ws = join(dir, 'workspaces', proj.id, 'research', 'problem-brief.md');
    expect(existsSync(ws)).toBe(true);
    expect(readFileSync(ws, 'utf8')).toContain('DEMO MODE');

    // Trace written
    const traceFile = join(dir, 'workspaces', proj.id, 'logs', 'agent-traces', `${run.id}.json`);
    expect(existsSync(traceFile)).toBe(true);
    const trace = JSON.parse(readFileSync(traceFile, 'utf8'));
    const kinds = trace.steps.map((s: { kind: string }) => s.kind);
    expect(kinds).toContain('llm_call');
    expect(kinds).toContain('tool_call');
    expect(kinds).toContain('final');

    // Task moved to review → approval pending
    const updated = (await call('GET', `/api/tasks/${task.id}`)).body;
    expect(updated.status).toBe('review');
    const approvals = (await call('GET', `/api/projects/${proj.id}/approvals?status=pending`)).body;
    expect(approvals).toHaveLength(1);
    expect(approvals[0].taskId).toBe(task.id);
  });

  it('blocks a tool call the agent lacks capability for (capability gate)', async () => {
    // Orchestrator has no workspace.read → even listing is denied → demo aborts honestly
    const { task } = await setupTask('orchestrator');
    const res = await call('POST', `/api/tasks/${task.id}/run`);
    expect(res.status).toBe(202);
    const run = await waitForRun(app, res.body.id);
    expect(run.artifactsWritten).toBe(0);
    expect(run.summary).toContain('Blocked');
    const t2 = (await call('GET', `/api/tasks/${task.id}`)).body;
    expect(t2.status).toBe('in_progress'); // no artifact → no review push
  });

  it('refuses a tool_call outside the resolved skill set — skills narrow, never widen', async () => {
    // A builder pack that suggests ONLY artifact.write — the agent keeps
    // workspace.read capability, but the run's offered set excludes
    // workspace.read_file. A hallucinated call to it must be refused at
    // execution time, not just absent from the offered list.
    await app.close();
    dir = mkdtempSync(join(tmpdir(), 'shos-isol-'));
    const skillsDir = join(dir, 'skills');
    mkdirSync(join(skillsDir, 'agents', 'builder'), { recursive: true });
    writeFileSync(join(skillsDir, 'agents', 'builder', 'manifest.json'), JSON.stringify({
      skillId: 'builder', version: '1.0.0', kind: 'agent',
      description: 'minimal builder pack for the isolation test',
      suggestedTools: ['artifact.write'],
      requiredCapabilities: ['artifact.write'],
    }));
    writeFileSync(join(skillsDir, 'agents', 'builder', 'instructions.md'),
      'You are the builder.');

    // A scripted provider: first turn hallucinates workspace.read_file
    // (capability-held but NOT offered), then returns a final answer.
    let calls = 0;
    const rogue: LLMProvider = {
      name: 'rogue', isDemo: false, model: 'rogue-1',
      async generate(): Promise<LLMResponse> {
        calls++;
        return calls === 1
          ? { content: '', toolCalls: [{ id: 'c1', name: 'workspace.read_file', arguments: { path: 'x' } }] }
          : { content: 'final answer', toolCalls: [] };
      },
    };
    app = buildApp(dir, { baseUrl: null, apiKey: null, model: null },
      rogue, { skillsDir });
    await app.ready();

    const { task } = await setupTask('builder');
    const res = await call('POST', `/api/tasks/${task.id}/run`);
    expect(res.status).toBe(202);
    const run = await waitForRun(app, res.body.id);
    expect(run.status).toBe('completed');
    expect(run.artifactsWritten).toBe(0);

    const detail = (await call('GET', `/api/runs/${run.id}`)).body;
    const toolResult = detail.trace.steps.find(
      (s: { kind: string; detail: { tool?: string } }) =>
        s.kind === 'tool_result' && s.detail.tool === 'workspace.read_file');
    expect(toolResult).toBeTruthy();
    expect(toolResult.detail.ok).toBe(false);
    expect(toolResult.detail.error).toContain('TOOL_NOT_GRANTED');
  });

  it('rejects running a task assigned to a human', async () => {
    const proj = (await call('POST', '/api/projects', { name: 'HP' })).body;
    const task = (await call('POST', `/api/projects/${proj.id}/tasks`, {
      title: 'human task', assignedAgent: 'human',
    })).body;
    const res = await call('POST', `/api/tasks/${task.id}/run`);
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('BAD_ASSIGNEE');
  });

  it('lists runs for a task and serves the trace via /api/runs/:id', async () => {
    const { task } = await setupTask();
    const accepted = (await call('POST', `/api/tasks/${task.id}/run`)).body;
    const run = await waitForRun(app, accepted.id);
    const list = (await call('GET', `/api/tasks/${task.id}/runs`)).body;
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(run.id);
    const detail = (await call('GET', `/api/runs/${run.id}`)).body;
    expect(detail.trace).not.toBeNull();
    expect(detail.trace.steps.length).toBeGreaterThan(0);
  });
});

describe('agent pause gate', () => {
  it('rejects runs for a paused agent and run-next reports the pause', async () => {
    const { proj, task } = await setupTask('research');
    const pause = await call('PATCH', '/api/agents/research', { status: 'paused' });
    expect(pause.status).toBe(200);

    const res = await call('POST', `/api/tasks/${task.id}/run`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('AGENT_PAUSED');

    const rn = await call('POST', `/api/projects/${proj.id}/run-next`);
    expect(rn.status).toBe(409);
    expect(rn.body.error).toContain('paused');

    // Resume → runs again.
    await call('PATCH', '/api/agents/research', { status: 'idle' });
    const ok = await call('POST', `/api/tasks/${task.id}/run`);
    expect(ok.status).toBe(202);
    expect((await waitForRun(app, ok.body.id)).status).toBe('completed');
  });
});

describe('POST /api/projects/:id/scaffold', () => {
  it('creates the research → architect → builder chain with dependencies', async () => {
    const proj = (await call('POST', '/api/projects', { name: 'PipeP', goal: 'build a thing' })).body;
    const res = await call('POST', `/api/projects/${proj.id}/scaffold`, {});
    expect(res.status).toBe(201);
    const [research, architect, builder] = res.body;
    expect(research.assignedAgent).toBe('research');
    expect(architect.assignedAgent).toBe('architect');
    expect(builder.assignedAgent).toBe('builder');
    expect(architect.dependencies).toEqual([research.id]);
    expect(builder.dependencies).toEqual([architect.id]);

    // Dependency gate: architect can't start while research is pending.
    const blocked = await call('POST', `/api/tasks/${architect.id}/status`, { to: 'in_progress' });
    expect(blocked.status).toBe(409);
    expect(blocked.body.code).toBe('DEPENDENCIES_NOT_MET');
  });
});

describe('context builder feeds upstream artifacts to downstream agents', () => {
  it('includes dependency-task artifact content in the run context', async () => {
    const proj = (await call('POST', '/api/projects', { name: 'CtxP', goal: 'ctx test' })).body;
    const research = (await call('POST', `/api/projects/${proj.id}/tasks`, {
      title: 'research', assignedAgent: 'research',
    })).body;
    const r1 = (await call('POST', `/api/tasks/${research.id}/run`)).body;
    await waitForRun(app, r1.id);
    // Approve the review so the chain can proceed.
    const appr = (await call('GET', `/api/projects/${proj.id}/approvals?status=pending`)).body[0];
    await call('POST', `/api/approvals/${appr.id}/decide`, { decision: 'approved' });

    const arch = (await call('POST', `/api/projects/${proj.id}/tasks`, {
      title: 'plan', assignedAgent: 'architect', dependencies: [research.id],
    })).body;
    const r2 = (await call('POST', `/api/tasks/${arch.id}/run`)).body;
    const run = await waitForRun(app, r2.id);
    expect(run.status).toBe('completed');

    // The trace should record that the research artifact reached the context.
    const detail = (await call('GET', `/api/runs/${run.id}`)).body;
    const llmCall = detail.trace.steps.find((s: { kind: string }) => s.kind === 'llm_call');
    expect(llmCall.detail.relatedArtifacts).toBe(1);
  });
});

describe('POST /api/tasks/:id/evaluate', () => {
  it('creates an evaluator task gated on the source task, which produces a report', async () => {
    const proj = (await call('POST', '/api/projects', { name: 'EvalP', goal: 'eval' })).body;
    const task = (await call('POST', `/api/projects/${proj.id}/tasks`, {
      title: 'do work', assignedAgent: 'research', acceptanceCriteria: ['report done'],
    })).body;
    const r0 = (await call('POST', `/api/tasks/${task.id}/run`)).body;
    await waitForRun(app, r0.id); // → review
    const appr = (await call('GET', `/api/projects/${proj.id}/approvals?status=pending`)).body[0];
    await call('POST', `/api/approvals/${appr.id}/decide`, { decision: 'approved' }); // → completed

    const evalRes = await call('POST', `/api/tasks/${task.id}/evaluate`);
    expect(evalRes.status).toBe(201);
    expect(evalRes.body.assignedAgent).toBe('evaluator');
    expect(evalRes.body.dependencies).toEqual([task.id]);

    // Idempotent — a second evaluate returns the same task.
    const again = await call('POST', `/api/tasks/${task.id}/evaluate`);
    expect(again.body.id).toBe(evalRes.body.id);

    const r3 = (await call('POST', `/api/tasks/${evalRes.body.id}/run`)).body;
    const run = await waitForRun(app, r3.id);
    expect(run.status).toBe('completed');
    const arts = (await call('GET', `/api/projects/${proj.id}/artifacts`)).body;
    expect(arts.some((a: { path: string }) => a.path.startsWith('testing/'))).toBe(true);
  });

  it('rejects evaluation of a task that has not reached review', async () => {
    const proj = (await call('POST', '/api/projects', { name: 'EP2' })).body;
    const task = (await call('POST', `/api/projects/${proj.id}/tasks`, {
      title: 'pending', assignedAgent: 'research',
    })).body;
    const res = await call('POST', `/api/tasks/${task.id}/evaluate`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('EVAL_STATE');
  });
});
