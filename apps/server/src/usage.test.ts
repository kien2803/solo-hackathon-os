import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';
import type { FastifyInstance } from 'fastify';
import type { ExecutionSession, UsageRecord, BudgetPolicy } from '@shos/shared';
import type { ExecutionBridge, StopOutcome } from './runtime/exec/bridge.js';
import type { LLMProvider, LLMResponse } from './runtime/providers/types.js';
import { openDatabase } from './db/database.js';
import { EventLog } from './domain/event-log.js';
import { reconcileOnBoot } from './domain/recovery.js';
import { UsageLedger } from './usage/ledger.js';
import { BudgetGuard } from './usage/budget-guard.js';
import { meteredGenerate } from './usage/metered.js';
import { DomainError } from './domain/errors.js';
import type { ExecConfig } from './config.js';

// Phase 4 — usage ledger, budget guard, Devin session governance.
// The "Devin" bridge here is a fake that satisfies the ExecutionBridge
// contract (plus `usage()`) — no network is touched; the point is that the
// service layer treats a billed backend honestly: confirmation required,
// sessions + ACU recorded, budgets enforced.

class FakeDevinBridge implements ExecutionBridge {
  name = 'devin';
  isDemo = false;
  acus: number | null = 7.5;
  async dispatch(input: { sessionId: string }) {
    return {
      dispatchId: `devin-${input.sessionId}`,
      runId: `https://app.devin.ai/sessions/devin-${input.sessionId}`,
      worktree: null, worktreeId: null,
    };
  }
  async status(): Promise<'done' | 'running' | 'failed' | 'unknown'> { return 'done'; }
  async collect() {
    return { output: '[devin] opened a PR', diffSummary: 'Pull requests:\nhttps://x/pr/1' };
  }
  async stop(): Promise<StopOutcome> { return 'stopped'; }
  async usage() { return { acus: this.acus }; }
}

// A devin bridge that stays 'running' until told otherwise — used to
// prove ACU reservations hold while a session is in flight.
class FlyingDevinBridge extends FakeDevinBridge {
  done = false;
  stopResult: 'stopped' | 'abandoned' = 'stopped';
  override async status() { return this.done ? 'done' : 'running'; }
  override async stop() { return this.stopResult; }
}

// A provider whose generate() is externally gated — lets a second call
// arrive while the first is still in flight (reservation held).
class GatedProvider implements LLMProvider {
  name = 'gated';
  isDemo = false;
  model = 'gated-1';
  release!: () => void;
  async generate(): Promise<LLMResponse> {
    await new Promise<void>((resolve) => { this.release = resolve; });
    return {
      content: 'ok', toolCalls: [],
      usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
    };
  }
}

// A non-demo provider that returns real usage numbers — its records land
// in the ledger as 'actual' and count against budgets.
class MeteredProvider implements LLMProvider {
  name = 'metered';
  isDemo = false;
  model = 'metered-1';
  async generate(): Promise<LLMResponse> {
    return {
      content: 'ok', toolCalls: [],
      usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
    };
  }
}

let dir: string;
let app: FastifyInstance;
let providerOverride: LLMProvider | undefined;

function makeApp(bridge?: ExecutionBridge) {
  return buildApp(dir, { baseUrl: null, apiKey: null, model: null },
    providerOverride, bridge ? { bridge } : {});
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shos-usage-'));
  app = makeApp();
  await app.ready();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
  providerOverride = undefined;
});

async function rebuild(bridge?: ExecutionBridge) {
  await app.close();
  app = makeApp(bridge);
  await app.ready();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await app.inject({
    method: method as 'GET', url: path,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });
  return { status: res.statusCode, body: res.statusCode === 204 ? null : res.json() };
}

async function createProject() {
  const res = await call('POST', '/api/projects', { name: 'UsageP', goal: 'g' });
  return res.body as { id: string };
}
async function createTask(projectId: string) {
  const res = await call('POST', `/api/projects/${projectId}/tasks`, {
    title: 'Build it', assignedAgent: 'builder',
  });
  return res.body as { id: string };
}
// Devin sessions must be bound to a registered git_remote repo — the
// tests register one so delegations pass the repo gate.
async function registerRepo(projectId: string) {
  await call('POST', `/api/projects/${projectId}/repositories`, {
    name: 'app', kind: 'git_remote', locator: 'acme/app',
  });
}
async function usageOf(projectId: string) {
  const res = await call('GET', `/api/projects/${projectId}/usage`);
  return res.body as {
    records: UsageRecord[]; policies: BudgetPolicy[];
    summary: { llmTokens: { tokens: number }; sessions: { count: number };
      devinAcus: { units: number } };
  };
}

describe('usage ledger — conversations', () => {
  it('records an llm_tokens row per agent reply', async () => {
    const p = await createProject();
    const conv = (await call('POST', `/api/projects/${p.id}/conversations`,
      { agentId: 'research' })).body as { id: string };
    await call('POST', `/api/conversations/${conv.id}/messages`, { content: 'hello?' });
    const u = await usageOf(p.id);
    const llm = u.records.filter(r => r.kind === 'llm_tokens');
    expect(llm.length).toBe(1);
    expect(llm[0].conversationId).toBe(conv.id);
    expect(llm[0].agentId).toBe('research');
    // demo provider reports synthetic usage → labelled 'estimated', never 'actual'
    expect(['estimated', 'unavailable']).toContain(llm[0].metricSource);
  });
});

describe('devin session governance', () => {
  it('refuses a billed devin session without explicit confirmation', async () => {
    await rebuild(new FakeDevinBridge());
    const p = await createProject();
    await registerRepo(p.id);
    const t = await createTask(p.id);
    const res = await call('POST', `/api/tasks/${t.id}/delegate`, {});
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CONFIRMATION_REQUIRED');
  });

  it('dispatches with confirmed:true and records session + ACU on collect', async () => {
    await rebuild(new FakeDevinBridge());
    const p = await createProject();
    await registerRepo(p.id);
    const t = await createTask(p.id);
    const res = await call('POST', `/api/tasks/${t.id}/delegate`, { confirmed: true });
    expect(res.status).toBe(201);
    const session = res.body as ExecutionSession;
    expect(session.backend).toBe('devin');
    expect(session.dispatchId).toMatch(/^devin-/);

    const done = (await call('GET', `/api/executions/${session.id}`)).body as ExecutionSession;
    expect(done.status).toBe('awaiting_collection');
    const collected = (await call('POST', `/api/executions/${session.id}/collect`))
      .body as ExecutionSession;
    expect(collected.status).toBe('completed');

    const u = await usageOf(p.id);
    expect(u.summary.sessions.count).toBe(1);
    const acu = u.records.find(r => r.kind === 'devin_acu');
    expect(acu?.units).toBe(7.5);
    expect(acu?.metricSource).toBe('actual');
  });

  it('records metric unavailable when the provider reports no ACU', async () => {
    const bridge = new FakeDevinBridge();
    bridge.acus = null;
    await rebuild(bridge);
    const p = await createProject();
    await registerRepo(p.id);
    const t = await createTask(p.id);
    const s = (await call('POST', `/api/tasks/${t.id}/delegate`, { confirmed: true }))
      .body as ExecutionSession;
    await call('POST', `/api/executions/${s.id}/collect`);
    const u = await usageOf(p.id);
    const acu = u.records.find(r => r.kind === 'devin_acu');
    expect(acu?.metricSource).toBe('unavailable');
    expect(acu?.units).toBeNull();
  });
});

describe('budget policies', () => {
  it('enforces max concurrent devin sessions', async () => {
    await rebuild(new FakeDevinBridge());
    const p = await createProject();
    await registerRepo(p.id);
    const pol = await call('POST', '/api/usage/policies', {
      scope: 'devin_sessions', metric: 'sessions', maxValue: 1,
    });
    expect(pol.status).toBe(201);

    const t1 = await createTask(p.id);
    const t2 = await createTask(p.id);
    expect((await call('POST', `/api/tasks/${t1.id}/delegate`, { confirmed: true })).status).toBe(201);
    const second = await call('POST', `/api/tasks/${t2.id}/delegate`, { confirmed: true });
    expect(second.status).toBe(429);
    expect(second.body.code).toBe('BUDGET_EXCEEDED');
  });

  it('enforces a per-agent token budget on chat turns', async () => {
    providerOverride = new MeteredProvider();
    await rebuild(); // same dir — policies persist across rebuild
    const p = await createProject();
    const conv = (await call('POST', `/api/projects/${p.id}/conversations`,
      { agentId: 'research' })).body as { id: string };
    // First turn spends 20 actual tokens (no policy yet — allowed).
    expect((await call('POST', `/api/conversations/${conv.id}/messages`,
      { content: 'go' })).status).toBe(201);
    // Cap just above current usage: the next turn's in-flight estimate
    // (20 used + estimate) projects over the cap → refused.
    await call('POST', '/api/usage/policies', {
      scope: 'agent', scopeId: 'research', metric: 'total_tokens', maxValue: 21,
    });
    const res = await call('POST', `/api/conversations/${conv.id}/messages`,
      { content: 'again' });
    expect(res.status).toBe(429);
    expect(res.body.code).toBe('BUDGET_EXCEEDED');
  });

  it('policy CRUD via the API', async () => {
    const created = await call('POST', '/api/usage/policies', {
      scope: 'project', scopeId: 'p1', metric: 'acus', maxValue: 10,
    });
    expect(created.status).toBe(201);
    const id = created.body.id as string;
    expect((await call('DELETE', `/api/usage/policies/${id}`)).status).toBe(204);
    expect((await call('DELETE', `/api/usage/policies/${id}`)).status).toBe(404);
  });

  it('re-setting the same scope+metric updates in place — budgets never stack', async () => {
    const first = await call('POST', '/api/usage/policies', {
      scope: 'agent', scopeId: 'builder', metric: 'acus', maxValue: 10,
    });
    expect(first.status).toBe(201);
    const second = await call('POST', '/api/usage/policies', {
      scope: 'agent', scopeId: 'builder', metric: 'acus', maxValue: 20,
    });
    // An update, not a new row — otherwise "raise to 20" would read as 30.
    expect(second.status).toBe(200);
    expect(second.body.id).toBe(first.body.id);
    const p = await createProject();
    const u = await usageOf(p.id);
    const acu = u.policies.filter(
      x => x.scope === 'agent' && x.scopeId === 'builder' && x.metric === 'acus');
    expect(acu).toHaveLength(1);
    expect(acu[0].maxValue).toBe(20);
  });

  it('an abandoned session still occupies a concurrency slot until the remote settles', async () => {
    const bridge = new FlyingDevinBridge();
    bridge.stopResult = 'abandoned';
    await rebuild(bridge);
    const p = await createProject();
    await registerRepo(p.id);
    await call('POST', '/api/usage/policies', {
      scope: 'devin_sessions', metric: 'sessions', maxValue: 1,
    });
    const t1 = await createTask(p.id);
    const s1 = (await call('POST', `/api/tasks/${t1.id}/delegate`,
      { confirmed: true })).body as ExecutionSession;
    // Unconfirmed stop — the remote may still be running, so the slot
    // must not free up yet.
    const cancelled = (await call('POST', `/api/executions/${s1.id}/cancel`))
      .body as ExecutionSession;
    expect(cancelled.remotePending).toBe(true);
    const t2 = await createTask(p.id);
    const blocked = await call('POST', `/api/tasks/${t2.id}/delegate`,
      { confirmed: true });
    expect(blocked.status).toBe(429);
    expect(blocked.body.code).toBe('BUDGET_EXCEEDED');
    // Remote reaches terminal → the slot frees.
    bridge.done = true;
    const settled = (await call('GET', `/api/executions/${s1.id}`))
      .body as ExecutionSession;
    expect(settled.remotePending).toBe(false);
    expect((await call('POST', `/api/tasks/${t2.id}/delegate`,
      { confirmed: true })).status).toBe(201);
  });
});

// ── Phase 8: reservations, reconciliation, full path coverage ──────────

describe('metered call — reservations', () => {
  it('holds headroom while in flight; concurrent call under a tight cap is refused', async () => {
    const db = openDatabase(mkdtempSync(join(tmpdir(), 'shos-p8-')));
    const ledger = new UsageLedger(db);
    const budget = new BudgetGuard(ledger, db);
    const provider = new GatedProvider();
    const scope = { projectId: 'p1' };
    // No policy yet → the first call's check passes, then it parks
    // inside the gated provider holding its reservation.
    const first = meteredGenerate(
      { provider, usage: ledger, budget }, scope,
      { messages: [{ role: 'user', content: 'x' }] },
    );
    // The first call is now in flight holding a reservation.
    const held = ledger.reservedSum({ projectId: 'p1', kind: 'llm_tokens' });
    expect(held.tokens).toBeGreaterThan(0);
    // A second call must see the held headroom. Cap = held + 1 → refused.
    ledger.setPolicy({ scope: 'project', scopeId: 'p1', metric: 'total_tokens', maxValue: held.tokens + 1 });
    await expect(meteredGenerate(
      { provider, usage: ledger, budget }, scope,
      { messages: [{ role: 'user', content: 'x' }] },
    )).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' });
    provider.release();
    await first;
    // Settled: reservation gone, actual row present.
    expect(ledger.reservedSum({ projectId: 'p1', kind: 'llm_tokens' }).tokens).toBe(0);
    expect(ledger.sum({ projectId: 'p1', kind: 'llm_tokens' }).tokens).toBe(20);
    db.close();
  });

  it('releases the reservation when the provider call fails — no phantom usage', async () => {
    const db = openDatabase(mkdtempSync(join(tmpdir(), 'shos-p8-')));
    const ledger = new UsageLedger(db);
    const failing: LLMProvider = {
      name: 'boom', isDemo: false, model: null,
      async generate() { throw new Error('upstream 500'); },
    };
    // Raw provider errors are wrapped — the upstream message can carry
    // request/account details and means nothing to a founder. The caller
    // gets a friendly DomainError; the raw error stays in the server log.
    await expect(meteredGenerate(
      { provider: failing, usage: ledger }, { projectId: 'p1' },
      { messages: [{ role: 'user', content: 'x' }] },
    )).rejects.toMatchObject({ code: 'LLM_PROVIDER_FAILED', statusCode: 503 });
    expect(ledger.reservedSum({ projectId: 'p1' }).tokens).toBe(0);
    expect(ledger.sum({ projectId: 'p1' }).count).toBe(0);
    db.close();
  });

  it('throws BUDGET_EXCEEDED (a DomainError), not a wrapped provider error', async () => {
    const db = openDatabase(mkdtempSync(join(tmpdir(), 'shos-p8-')));
    const ledger = new UsageLedger(db);
    const budget = new BudgetGuard(ledger, db);
    ledger.setPolicy({ scope: 'project', scopeId: 'p1', metric: 'total_tokens', maxValue: 0 });
    await expect(meteredGenerate(
      { provider: new MeteredProvider(), usage: ledger, budget }, { projectId: 'p1' },
      { messages: [{ role: 'user', content: 'x' }] },
    )).rejects.toBeInstanceOf(DomainError);
    db.close();
  });
});

describe('reservation lifecycle', () => {
  it('a reservation held by a live session does not expire — TTL only bounds leaks', async () => {
    const db = openDatabase(mkdtempSync(join(tmpdir(), 'shos-p0-')));
    const ledger = new UsageLedger(db);
    const t = new Date().toISOString();
    db.prepare('INSERT INTO projects (id, name, created_at, updated_at) VALUES (?,?,?,?)')
      .run('p1', 'P', t, t);
    const ins = db.prepare(
      `INSERT INTO execution_sessions
        (id, project_id, agent_id, backend, status, instructions, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?)`);
    ins.run('s-live', 'p1', 'builder', 'devin', 'running', 'x', t, t);
    ins.run('s-done', 'p1', 'builder', 'devin', 'completed', 'x', t, t);
    ins.run('s-pend', 'p1', 'builder', 'devin', 'cancelled', 'x', t, t);
    db.prepare('UPDATE execution_sessions SET remote_pending = 1 WHERE id = ?')
      .run('s-pend');
    // All four reservations are already past their TTL:
    const hold = (sid: string, units: number) => ledger.reserve({
      projectId: 'p1', agentId: 'builder', executionSessionId: sid,
      kind: 'devin_acu', units, ttlMs: -1000,
    });
    hold('s-live', 3);
    hold('s-done', 4);
    hold('s-pend', 5);
    hold('ghost-session', 6); // no session row at all — orphaned hold
    // Live (3) + remote-pending (5) keep holding; a finished session's
    // (4) and an orphaned (6) hold expire normally.
    expect(ledger.reservedSum({ projectId: 'p1', kind: 'devin_acu' }).units).toBe(8);
    db.close();
  });

  it('boot cleanup keeps live-session holds — a restart must not free a live hold', async () => {
    const db = openDatabase(mkdtempSync(join(tmpdir(), 'shos-p0-')));
    const ledger = new UsageLedger(db);
    const events = new EventLog(db);
    const t = new Date().toISOString();
    db.prepare('INSERT INTO projects (id, name, created_at, updated_at) VALUES (?,?,?,?)')
      .run('p1', 'P', t, t);
    const ins = db.prepare(
      `INSERT INTO execution_sessions
        (id, project_id, agent_id, backend, status, instructions, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?)`);
    ins.run('s-live', 'p1', 'builder', 'devin', 'running', 'x', t, t);
    ins.run('s-done', 'p1', 'builder', 'devin', 'completed', 'x', t, t);
    ins.run('s-pend', 'p1', 'builder', 'devin', 'cancelled', 'x', t, t);
    db.prepare('UPDATE execution_sessions SET remote_pending = 1 WHERE id = ?')
      .run('s-pend');
    const hold = (sid: string, units: number) => ledger.reserve({
      projectId: 'p1', agentId: 'builder', executionSessionId: sid,
      kind: 'devin_acu', units, ttlMs: -1000,
    });
    hold('s-live', 3);
    hold('s-done', 4);
    hold('s-pend', 5);
    hold('ghost-session', 6);
    reconcileOnBoot(db, events);
    // Live (3) + remote-pending (5) survive the restart; done (4) +
    // orphan (6) are purged — same predicate as reservedSum().
    const rows = db.prepare(
      'SELECT execution_session_id AS sid FROM usage_reservations ORDER BY sid',
    ).all() as { sid: string }[];
    expect(rows.map(r => r.sid)).toEqual(['s-live', 's-pend']);
    expect(ledger.reservedSum({ projectId: 'p1', kind: 'devin_acu' }).units).toBe(8);
    db.close();
  });
});

describe('Phase 8 — path coverage', () => {
  it('decompose records an llm_tokens row attributed to the orchestrator', async () => {
    const p = await createProject();
    const res = await call('POST', `/api/projects/${p.id}/decompose`,
      { goal: 'test goal' });
    expect(res.status).toBe(201);
    const u = await usageOf(p.id);
    const llm = u.records.filter(r => r.kind === 'llm_tokens');
    expect(llm.length).toBe(1);
    expect(llm[0].agentId).toBe('agent:orchestrator');
  });
});

describe('Phase 8 — Devin ACU reconciliation', () => {
  const EXEC_DEVIN: ExecConfig = {
    backend: 'devin', orcaBin: 'orca', orcaAgent: 'codex', orcaRepo: '.',
    dispatchTimeoutMs: 5000, pollTimeoutMs: 5000, runTimeoutMs: 5000,
    verifyCommands: [], verifyTimeoutMs: 5000,
    devinApiKey: 'k', devinOrgId: 'o',
    devinBaseUrl: 'https://example.invalid', devinMaxAcu: 4,
  };

  it('holds the ACU cap while a session runs — a second delegation is refused', async () => {
    const bridge = new FlyingDevinBridge();
    bridge.acus = 2;
    await app.close();
    app = buildApp(dir, { baseUrl: null, apiKey: null, model: null },
      undefined, { exec: EXEC_DEVIN, bridge });
    await app.ready();
    const p = await createProject();
    await registerRepo(p.id);
    await call('POST', '/api/usage/policies', {
      scope: 'project', scopeId: p.id, metric: 'acus', maxValue: 7,
    });
    const t1 = await createTask(p.id);
    const t2 = await createTask(p.id);
    const first = (await call('POST', `/api/tasks/${t1.id}/delegate`,
      { confirmed: true })).body as ExecutionSession;
    expect(first.id).toBeTruthy();
    // Session 1 is in flight holding 4 ACU; second asks 4 more → 4+4 > 7.
    const second = await call('POST', `/api/tasks/${t2.id}/delegate`, { confirmed: true });
    expect(second.status).toBe(429);
    expect(second.body.code).toBe('BUDGET_EXCEEDED');
    // Settle session 1 — actual ACU 2 reconciles; headroom returns.
    bridge.done = true;
    const sid = first.id;
    await call('GET', `/api/executions/${sid}`); // refresh → awaiting_collection
    expect((await call('POST', `/api/executions/${sid}/collect`)).status).toBe(200);
    expect((await call('POST', `/api/tasks/${t2.id}/delegate`, { confirmed: true }))
      .status).toBe(201); // 2 used + 4 requested ≤ 7
  });

  it('records ACU when a session fails — failed spend still counts', async () => {
    const bridge = new FakeDevinBridge();
    bridge.acus = 3;
    bridge.status = async () => 'failed' as const;
    await app.close();
    app = buildApp(dir, { baseUrl: null, apiKey: null, model: null },
      undefined, { exec: EXEC_DEVIN, bridge });
    await app.ready();
    const p = await createProject();
    await registerRepo(p.id);
    const t = await createTask(p.id);
    const s = (await call('POST', `/api/tasks/${t.id}/delegate`, { confirmed: true }))
      .body as ExecutionSession;
    const after = (await call('GET', `/api/executions/${s.id}`)).body as ExecutionSession;
    expect(after.status).toBe('failed');
    const u = await usageOf(p.id);
    const acu = u.records.find(r => r.kind === 'devin_acu');
    expect(acu?.units).toBe(3);
    expect(acu?.metricSource).toBe('actual');
  });
});
