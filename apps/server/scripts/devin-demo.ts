// Devin-agent-runtime — runnable demo scenario (spec §I).
// Two agents run real backend sessions through a FAKE Devin bridge —
// the whole pipeline is real (sessions, budgets, reservations, ledger,
// board posts) but no network and zero real ACU is spent.
//
//   cd apps/server && node --import tsx scripts/devin-demo.ts
//
// Exit 0 = every check passed.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../src/app.js';
import type { ExecutionBridge } from '../src/runtime/exec/bridge.js';
import type { ExecConfig } from '../src/config.js';
import type { AgentRun, AgentUsageSummary, TeamMessage } from '@shos/shared';

// ── fake Devin: reports whatever ACU we set, finishes on command ──────
class FakeDevinBridge implements ExecutionBridge {
  name = 'devin';
  isDemo = false;
  acus: number | null = 3.2;
  async dispatch(input: { sessionId: string }) {
    return {
      dispatchId: `devin-${input.sessionId}`,
      runId: `https://app.devin.ai/sessions/devin-${input.sessionId}`,
      worktree: null, worktreeId: null,
    };
  }
  async status() { return 'done' as const; }
  async collect() {
    return { output: '[devin] implemented the change, opened a PR', diffSummary: 'pr/7' };
  }
  async usage() { return { acus: this.acus }; }
  async stop() { return 'stopped' as const; }
}

const EXEC_DEVIN: ExecConfig = {
  backend: 'devin', orcaBin: 'orca', orcaAgent: 'codex', orcaRepo: '.',
  dispatchTimeoutMs: 5000, pollTimeoutMs: 50, runTimeoutMs: 30_000,
  verifyCommands: [], verifyTimeoutMs: 5000,
  devinApiKey: 'demo-key', devinOrgId: 'demo-org',
  devinBaseUrl: 'https://example.invalid', devinMaxAcu: 10,
};

const dir = mkdtempSync(join(tmpdir(), 'shos-devin-demo-'));
const bridge = new FakeDevinBridge();
const app = buildApp(dir, { baseUrl: null, apiKey: null, model: null },
  undefined, { exec: EXEC_DEVIN, bridge });

let failures = 0;
function check(name: string, cond: boolean, detail = '') {
  if (cond) { console.log(`  ok  ${name}`); return; }
  failures++;
  console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await app.inject({
    method: method as 'GET', url: path,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}

async function waitRun(id: string, timeoutMs = 20_000): Promise<AgentRun> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = (await call('GET', `/api/runs/${id}`)).body as AgentRun;
    if (['completed', 'failed', 'timeout'].includes(r.status)) return r;
    if (Date.now() > deadline) throw new Error(`run ${id} stuck at ${r.status}`);
    await new Promise(rr => setTimeout(rr, 100));
  }
}

async function agentUsage(projectId: string): Promise<AgentUsageSummary[]> {
  return (await call('GET', `/api/usage/agents?project=${projectId}`)).body;
}

function printTable(rows: AgentUsageSummary[]) {
  console.log('\n  Agent                Alloc   Used   Resv   Left  Sessions  Tasks ✓/✗/▶');
  console.log('  ' + '─'.repeat(72));
  let totA = 0, totU = 0, totR = 0;
  for (const r of rows) {
    totA += r.allocatedAcu ?? 0; totU += r.usedAcu; totR += r.reservedAcu;
    const left = r.remainingAcu == null ? '—' : String(r.remainingAcu);
    console.log(
      `  ${r.agentId.padEnd(20)} ${String(r.allocatedAcu ?? '—').padStart(5)}` +
      ` ${String(r.usedAcu).padStart(6)} ${String(r.reservedAcu).padStart(6)}` +
      ` ${left.padStart(6)} ${String(r.activeSessions).padStart(8)}` +
      `  ${r.tasks.completed}/${r.tasks.failed}/${r.tasks.running}`);
  }
  console.log('  ' + '─'.repeat(72));
  console.log(`  ${'TOTAL'.padEnd(20)} ${String(totA).padStart(5)} ${String(totU).padStart(6)} ${String(totR).padStart(6)}`);
}

try {
  await app.ready();
  console.log('devin-demo: app booted (fake bridge — no real ACU)\n');

  // ── 1. Setup: project + registered repo + per-agent budgets ──────────
  const p = (await call('POST', '/api/projects', { name: 'DemoProj', goal: 'ship' })).body;
  check('project created', !!p?.id);

  const repo = await call('POST', `/api/projects/${p.id}/repositories`, {
    name: 'app', kind: 'git_remote', locator: 'acme/app',
  });
  check('git_remote repo registered (acme/app)', repo.status === 201);

  for (const [agentId, max] of [['research', 30], ['builder', 60]] as const) {
    const pol = await call('POST', '/api/usage/policies', {
      scope: 'agent', scopeId: agentId, metric: 'acus', maxValue: max,
    });
    check(`budget set: ${agentId} = ${max} ACU`, pol.status === 201);
  }

  // ── 2. Researcher runs a Devin session (3.2 ACU) ─────────────────────
  const t1 = (await call('POST', `/api/projects/${p.id}/tasks`, {
    title: 'Market research sweep', description: 'research competitors',
    assignedAgent: 'research',
  })).body;
  bridge.acus = 3.2;
  const run1 = (await call('POST', `/api/tasks/${t1.id}/run`, {
    engine: 'devin', confirmed: true,
  })).body;
  check('research run accepted', !!run1?.id);
  const r1 = await waitRun(run1.id);
  check(`research run ${r1.status}`, r1.status === 'completed', r1.error);

  // ── 3. Builder runs a Devin session (8.1 ACU) ────────────────────────
  const t2 = (await call('POST', `/api/projects/${p.id}/tasks`, {
    title: 'Implement landing page', description: 'build the page',
    assignedAgent: 'builder',
  })).body;
  bridge.acus = 8.1;
  const run2 = (await call('POST', `/api/tasks/${t2.id}/run`, {
    engine: 'devin', confirmed: true,
  })).body;
  const r2 = await waitRun(run2.id);
  check(`builder run ${r2.status}`, r2.status === 'completed', r2.error);

  // ── 4. Per-agent usage — the spec's table ────────────────────────────
  const rows = await agentUsage(p.id);
  printTable(rows);
  const research = rows.find(r => r.agentId === 'research');
  const builder = rows.find(r => r.agentId === 'builder');
  check('research ACU attributed to research', research?.usedAcu === 3.2,
    `got ${research?.usedAcu}`);
  check('builder ACU attributed to builder', builder?.usedAcu === 8.1,
    `got ${builder?.usedAcu}`);
  check('research remaining = 30 - 3.2', research?.remainingAcu === 26.8,
    `got ${research?.remainingAcu}`);
  check('builder remaining = 60 - 8.1', builder?.remainingAcu === 51.9,
    `got ${builder?.remainingAcu}`);

  // ── 5. Budget block — cut builder to 5 ACU, next run is refused ──────
  const bPolicy = ((await call('GET', `/api/projects/${p.id}/usage`)).body.policies
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .find((x: any) => x.scope === 'agent' && x.scopeId === 'builder' && x.metric === 'acus'));
  await call('DELETE', `/api/usage/policies/${bPolicy.id}`);
  await call('POST', '/api/usage/policies', {
    scope: 'agent', scopeId: 'builder', metric: 'acus', maxValue: 5,
  });
  const t3 = (await call('POST', `/api/projects/${p.id}/tasks`, {
    title: 'Another build task', description: 'more work', assignedAgent: 'builder',
  })).body;
  const run3 = (await call('POST', `/api/tasks/${t3.id}/run`, {
    engine: 'devin', confirmed: true,
  })).body;
  const r3 = await waitRun(run3.id);
  check('builder over-budget run refused honestly', r3.status === 'failed',
    `status=${r3.status}`);
  check('failure cites the budget', /BUDGET|budget|ACU/i.test(r3.error ?? ''),
    r3.error);

  // ── 6. Team room — founder-language settle posts ─────────────────────
  const board = (await call('GET', `/api/projects/${p.id}/team`)).body as TeamMessage[];
  const settle = board.filter(m => (m.refs as { runId?: string })?.runId);
  console.log('\n  Team room:');
  for (const m of settle) console.log(`    • ${m.content}`);
  check('research settle post mentions ACU', /3\.2 ACU/i.test(settle[0]?.content ?? '')
    || /ACU/i.test(settle.map(m => m.content).join(' ')),
    settle[0]?.content);
  check('failure post reports released reservation',
    /released|reserved/i.test(settle.map(m => m.content).join(' ')),
    'no failure settle post found');

  // ── summary ──────────────────────────────────────────────────────────
  console.log('');
  if (failures) { console.error(`devin-demo: ${failures} check(s) FAILED`); process.exitCode = 1; }
  else console.log('devin-demo: PASS');
} finally {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}
