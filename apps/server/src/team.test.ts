import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';
import { waitForRun } from './test-utils.js';
import type { FastifyInstance } from 'fastify';
import type { LLMProvider, LLMResponse } from './runtime/providers/types.js';
import type { AgentHandoff, TeamMessage, AgentTask } from '@shos/shared';

// Blueprint V1 Phase 3 — handoffs, team room, read-only Team Reporter.

let dir: string;
let app: FastifyInstance;
let scripted: ScriptedProvider;
let useScripted = false;

class ScriptedProvider implements LLMProvider {
  name = 'scripted';
  isDemo = false;
  model = 'test-model';
  calls: { name: string; arguments: Record<string, unknown> }[] = [];
  seen: { role: string; content: string }[][] = [];
  async generate(input: { messages: { role: string; content: string }[] }): Promise<LLMResponse> {
    this.seen.push(input.messages);
    const [call, ...rest] = this.calls;
    this.calls = rest;
    if (call) return { content: '', toolCalls: [{ id: 'c1', ...call }] };
    return { content: 'done', toolCalls: [] };
  }
}

function makeApp() {
  return buildApp(dir, { baseUrl: null, apiKey: null, model: null },
    useScripted ? scripted : undefined);
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shos-team-'));
  scripted = new ScriptedProvider();
  app = makeApp();
  await app.ready();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
  useScripted = false;
});

async function rebuild(useProvider: boolean) {
  useScripted = useProvider;
  await app.close();
  app = makeApp();
  await app.ready();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await app.inject({
    method: method as 'GET', url: path,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });
  return { status: res.statusCode, body: res.json() };
}

async function createProject() {
  const res = await call('POST', '/api/projects', { name: 'TeamP', goal: 'g' });
  expect(res.status).toBe(201);
  return res.body as { id: string };
}

async function createTask(projectId: string, agent = 'research') {
  const res = await call('POST', `/api/projects/${projectId}/tasks`, {
    title: 'Do research', assignedAgent: agent, description: 'Find the problem.',
  });
  expect(res.status).toBe(201);
  return res.body as { id: string };
}

describe('handoffs (Phase 3)', () => {
  it('handoff.create tool → stored handoff + team room notice', async () => {
    await rebuild(true);
    const p = await createProject();
    const task = await createTask(p.id, 'research');
    scripted.calls = [
      { name: 'handoff.create', arguments: {
        toAgent: 'architect', objective: 'Design the API layer',
        findings: 'Problem brief approved', nextAction: 'Draft API contracts',
      } },
    ];
    const accepted = (await call('POST', `/api/tasks/${task.id}/run`)).body as { id: string };
    await waitForRun(app, accepted.id);

    const handoffs = (await call('GET', `/api/projects/${p.id}/handoffs`)).body as AgentHandoff[];
    expect(handoffs).toHaveLength(1);
    expect(handoffs[0].fromAgent).toBe('research');
    expect(handoffs[0].toAgent).toBe('architect');
    expect(handoffs[0].taskId).toBe(task.id);
    expect(handoffs[0].status).toBe('pending');

    const feed = (await call('GET', `/api/projects/${p.id}/team`)).body as TeamMessage[];
    const notice = feed.find(m => m.kind === 'handoff');
    expect(notice).toBeTruthy();
    expect(notice!.refs.handoffId).toBe(handoffs[0].id);
  });

  it('accept + createTask spawns the receiver task with handoff context', async () => {
    const p = await createProject();
    // Handoffs also arrive via the human path — same service.
    const task = await createTask(p.id, 'research');
    // Create via a scripted run for realism in one step: use the tool path
    // through a run here is covered above; direct service route is the
    // decide endpoint, so seed a handoff through a run-less path:
    // post a founder message is unrelated — use the tool result above is
    // enough; here create via a second project call is not possible
    // (handoffs only come from the tool), so run one quickly.
    await rebuild(true);
    scripted.calls = [
      { name: 'handoff.create', arguments: {
        toAgent: 'builder', objective: 'Build slice 1',
        findings: 'architecture approved', acceptanceCriteria: 'tests pass',
      } },
    ];
    const run = (await call('POST', `/api/tasks/${task.id}/run`)).body as { id: string };
    await waitForRun(app, run.id);
    const [h] = (await call('GET', `/api/projects/${p.id}/handoffs`)).body as AgentHandoff[];

    const decided = (await call('POST', `/api/handoffs/${h.id}/decide`,
      { decision: 'accepted', createTask: true })).body as AgentHandoff;
    expect(decided.status).toBe('accepted');
    expect(decided.taskId).toBe(task.id);        // origin task preserved
    expect(decided.resultTaskId).toBeTruthy();
    expect(decided.resultTaskId).not.toBe(task.id);

    const newTask = (await call('GET', `/api/tasks/${decided.resultTaskId}`)).body as AgentTask;
    expect(newTask.assignedAgent).toBe('builder');
    expect(newTask.description).toContain(h.id);
    expect(newTask.description).toContain('architecture approved');

    // Idempotent guard — already decided.
    const again = await call('POST', `/api/handoffs/${h.id}/decide`, { decision: 'accepted' });
    expect(again.status).toBe(409);
  });
});

describe('team reporter (Phase 3)', () => {
  it('generate report → reporter message posted to the room', async () => {
    const p = await createProject();
    const res = await call('POST', `/api/projects/${p.id}/team/report`, { language: 'en' });
    expect(res.status).toBe(201);
    const msg = res.body as TeamMessage;
    expect(msg.kind).toBe('reporter');
    expect(msg.actor).toBe('system:reporter');

    const feed = (await call('GET', `/api/projects/${p.id}/team`)).body as TeamMessage[];
    expect(feed.some(m => m.id === msg.id)).toBe(true);
  });

  it('founder post → reporter answers in place (demo-labelled)', async () => {
    const p = await createProject();
    const res = await call('POST', `/api/projects/${p.id}/team/messages`,
      { content: 'How is the team doing?' });
    expect(res.status).toBe(201);
    const answer = res.body as TeamMessage;
    expect(answer.kind).toBe('reporter');
    // Demo provider output is labelled — honesty rule.
    expect(answer.content).toContain('[DEMO]');

    const feed = (await call('GET', `/api/projects/${p.id}/team`)).body as TeamMessage[];
    expect(feed.find(m => m.kind === 'founder')?.content).toContain('How is the team');
    expect(feed[feed.length - 1].kind).toBe('reporter');
  });

  it('reporter receives real project facts — pending decisions included', async () => {
    await rebuild(true);
    const p = await createProject();
    // Create a pending approval: task → in_progress → review opens the
    // task_review gate — the honest path (no decompose LLM needed).
    const task = await createTask(p.id, 'research');
    await call('POST', `/api/tasks/${task.id}/status`, { to: 'in_progress' });
    await call('POST', `/api/tasks/${task.id}/status`, { to: 'review' });
    await call('POST', `/api/projects/${p.id}/team/report`, { language: 'en' });
    // The reporter's user message must carry the gathered facts digest —
    // task counts and the pending decision.
    const reportCall = scripted.seen[scripted.seen.length - 1];
    const userMsg = reportCall.find(m => m.role === 'user')?.content ?? '';
    expect(userMsg).toContain('Tasks:');
    expect(userMsg).toContain('Pending decisions:');
    expect(userMsg).toContain('Recent activity');

    // The digest must count the real terminal status — 'completed', not
    // a fictitious 'done' bucket (regression: completed tasks were
    // invisible to the Reporter).
    const approvals = (await call('GET', `/api/projects/${p.id}/approvals`)).body as { id: string }[];
    await call('POST', `/api/approvals/${approvals[0].id}/decide`, { decision: 'approved' });
    await call('POST', `/api/projects/${p.id}/team/report`, { language: 'en' });
    const digest2 = scripted.seen[scripted.seen.length - 1]
      .find(m => m.role === 'user')?.content ?? '';
    expect(digest2).toContain('completed: 1');
  });
});
