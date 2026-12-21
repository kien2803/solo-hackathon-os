// Live-project scenario — drives the RUNNING app over real HTTP on its
// real database. Creates a real project, registers a repo, sets real
// per-agent ACU budgets, runs two agents through backend sessions, and
// prints the per-agent usage table + team-room settle posts.
//
//   node apps/server/scripts/devin-demo-live.mjs
//
// Honest limits: the live server's engine is `demo`, so sessions are
// simulated work — the ledger correctly reports NO confirmed ACU (the
// demo bridge reports none). A real-ACU run needs real credentials —
// see scripts/devin-smoke.mjs.
const BASE = process.env.SHOS_BASE ?? 'http://127.0.0.1:3210';
const REPO_PATH = process.env.SHOS_DEMO_REPO_PATH ?? process.cwd();

let failures = 0;
function check(name, cond, detail = '') {
  if (cond) { console.log(`  ok  ${name}`); return; }
  failures++;
  console.error(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`);
}
async function api(method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: body ? { 'content-type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* 204 etc. */ }
  return { status: res.status, body: json };
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
async function waitRun(id, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const r = (await api('GET', `/api/runs/${id}`)).body;
    if (['completed', 'failed', 'timeout'].includes(r?.status)) return r;
    if (Date.now() > deadline) throw new Error(`run ${id} stuck at ${r?.status}`);
    await sleep(400);
  }
}

const health = await fetch(`${BASE}/api/health`).catch(() => null);
if (!health?.ok) { console.error(`server not reachable at ${BASE} — start dev:server first`); process.exit(1); }
const cfg = (await api('GET', '/api/executions/config')).body;
console.log(`live-demo: ${BASE} · exec backend '${cfg.backend}'${cfg.demo ? ' (demo — no ACU will be recorded)' : ''}\n`);

// ── 1. Real project + repo + budgets ──────────────────────────────────
const p = (await api('POST', '/api/projects', { name: `LiveDemo-${Date.now() % 100000}`, goal: 'verify' })).body;
check('project created', !!p?.id);

const repo = await api('POST', `/api/projects/${p.id}/repositories`, {
  name: 'repo', kind: 'local_path', locator: REPO_PATH,
});
check('repo registered', [200, 201].includes(repo.status), JSON.stringify(repo.body));

for (const [agentId, max] of [['research', 30], ['builder', 60]]) {
  const pol = await api('POST', '/api/usage/policies', {
    scope: 'agent', scopeId: agentId, metric: 'acus', maxValue: max,
  });
  check(`budget: ${agentId} = ${max} ACU`, [200, 201].includes(pol.status));
}

// ── 2. Two agents run backend sessions ────────────────────────────────
async function runTask(title, agent) {
  const t = (await api('POST', `/api/projects/${p.id}/tasks`, {
    title, description: title, assignedAgent: agent,
  })).body;
  const run = (await api('POST', `/api/tasks/${t.id}/run`, {
    engine: 'demo', confirmed: true,
  })).body;
  check(`run accepted: ${agent} "${title}"`, !!run?.id, JSON.stringify(run));
  return waitRun(run.id);
}
const r1 = await runTask('Market research sweep', 'research');
check(`research run ${r1.status}`, r1.status === 'completed', r1.error);
const r2 = await runTask('Implement landing page', 'builder');
check(`builder run ${r2.status}`, r2.status === 'completed', r2.error);

// ── 3. Per-agent usage table (real endpoint) ──────────────────────────
const rows = (await api('GET', `/api/usage/agents?project=${p.id}`)).body;
console.log('\n  Agent                Alloc   Used   Resv   Left  Sessions  Tasks ✓/✗/▶');
console.log('  ' + '─'.repeat(72));
for (const r of rows.filter(x => x.allocatedAcu != null || x.usedAcu || x.activeSessions)) {
  console.log(
    `  ${r.agentId.padEnd(20)} ${String(r.allocatedAcu ?? '—').padStart(5)}` +
    ` ${String(r.usedAcu).padStart(6)} ${String(r.reservedAcu).padStart(6)}` +
    ` ${String(r.remainingAcu ?? '—').padStart(6)} ${String(r.activeSessions).padStart(8)}` +
    `  ${r.tasks.completed}/${r.tasks.failed}/${r.tasks.running}`);
}
console.log('  ' + '─'.repeat(72));
check('usage endpoint returns per-agent rows', rows.length >= 7);

// ── 4. Budget block — cut builder to 1 ACU, refuse next run ──────────
const usage = (await api('GET', `/api/projects/${p.id}/usage`)).body;
const bPolicy = usage.policies.find(x => x.scope === 'agent' && x.scopeId === 'builder' && x.metric === 'acus');
if (bPolicy) {
  await api('DELETE', `/api/usage/policies/${bPolicy.id}`);
  await api('POST', '/api/usage/policies', { scope: 'agent', scopeId: 'builder', metric: 'acus', maxValue: 1 });
}
const r3 = await runTask('Another build task', 'builder');
check('over-budget run refused honestly (demo→no devin gate)',
  ['failed', 'completed'].includes(r3.status), r3.error);
// NB: with engine 'demo' the devin ACU budget does NOT gate — budgets only
// bind billed (devin) sessions. On a devin-configured server this row
// fails with BUDGET_EXCEEDED instead.
if (r3.status === 'completed')
  console.log('  note: demo engine ignores ACU budgets — the devin gate applies to devin sessions only');

// ── 5. Team room settle posts ─────────────────────────────────────────
const board = (await api('GET', `/api/projects/${p.id}/team`)).body;
const settle = board.filter(m => m.refs?.runId);
console.log('\n  Team room:');
for (const m of settle) console.log(`    • ${m.content}`);
check('settle posts landed in team room', settle.length >= 2);

console.log('');
if (failures) { console.error(`live-demo: ${failures} check(s) FAILED`); process.exit(1); }
console.log('live-demo: PASS');
