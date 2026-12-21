// Live smoke test — Phase 10. Boots the REAL server process (tsx), drives
// the core lifecycle over real HTTP, and verifies each step's result.
// No unit-test injection: real fastify listener, real sqlite, real fetch.
// Exit 0 = every check verified; exit 1 = first failure details printed.
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3417;
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = mkdtempSync(join(tmpdir(), 'shos-smoke-'));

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

// node --import tsx — cross-platform (no npx/cmd shim needed).
const srv = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
  cwd: serverDir,
  env: { ...process.env, SHOS_PORT: String(PORT), SHOS_DATA_DIR: dataDir,
    SHOS_EXEC_BACKEND: 'demo' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
srv.stderr.on('data', d => process.stderr.write(d));

let srvReady = false;
try {
  for (let i = 0; i < 60 && !srvReady; i++) {
    await sleep(500);
    try { srvReady = (await fetch(`${BASE}/api/health`)).ok; } catch { /* not up yet */ }
  }
  if (!srvReady) { console.error('FAIL  server did not start'); process.exit(1); }
  console.log('smoke: server up');

  // Project + task + agent run
  const p = (await api('POST', '/api/projects', { name: 'Smoke', goal: 'verify' })).body;
  check('project created', !!p?.id);
  const t = (await api('POST', `/api/projects/${p.id}/tasks`,
    { title: 'Write a note', assignedAgent: 'research' })).body;
  check('task created', !!t?.id);
  const run = (await api('POST', `/api/tasks/${t.id}/run`)).body;
  check('run accepted', !!run?.id);
  let final = null;
  for (let i = 0; i < 80; i++) {
    await sleep(250);
    const r = (await api('GET', `/api/runs/${run.id}`)).body;
    if (r && r.status !== 'running') { final = r; break; }
  }
  check('run reaches terminal state', !!final, 'still running after 20s');
  check('run completed', final?.status === 'completed', `status=${final?.status}`);

  // Approval gate: task in review → approve → completed.
  const taskAfter = (await api('GET', `/api/tasks/${t.id}`)).body;
  check('task moved to review', taskAfter?.status === 'review', `status=${taskAfter?.status}`);
  const approvals = (await api('GET', `/api/projects/${p.id}/approvals?status=pending`)).body;
  const apr = approvals?.[0];
  check('review approval pending', !!apr?.id);
  if (apr?.id) {
    const decided = await api('POST', `/api/approvals/${apr.id}/decide`, { decision: 'approved' });
    check('approval decided', decided.status === 200);
    const done = (await api('GET', `/api/tasks/${t.id}`)).body;
    check('task completed via gate', done?.status === 'completed');
  }

  // Demo execution session: delegate → refresh → collect.
  const t2 = (await api('POST', `/api/projects/${p.id}/tasks`,
    { title: 'Exec work', assignedAgent: 'builder' })).body;
  const sess = (await api('POST', `/api/tasks/${t2.id}/delegate`,
    { instructions: 'smoke', confirmed: true })).body;
  check('demo session delegated', sess?.backend === 'demo', `backend=${sess?.backend}`);
  let collected = null;
  for (let i = 0; i < 40; i++) {
    await sleep(250);
    const s = (await api('GET', `/api/executions/${sess.id}`)).body;
    if (s?.status === 'awaiting_collection') {
      collected = (await api('POST', `/api/executions/${sess.id}/collect`)).body;
      break;
    }
  }
  check('session collected', collected?.status === 'completed',
    `status=${collected?.status}`);

  // Audit + usage surfaces return verifiable data.
  const events = (await api('GET', `/api/projects/${p.id}/events`)).body;
  check('audit events recorded', Array.isArray(events) && events.length > 5,
    `${events?.length ?? 0} events`);
  const usage = (await api('GET', `/api/projects/${p.id}/usage`)).body;
  check('usage ledger populated',
    Array.isArray(usage?.records) && usage.records.length > 0);
  const artifacts = (await api('GET', `/api/projects/${p.id}/artifacts`)).body;
  check('artifacts written', Array.isArray(artifacts) && artifacts.length > 0);
} finally {
  srv.kill();
  // Windows: the SQLite file stays locked until the server fully exits —
  // wait for it before cleaning the temp dir.
  await Promise.race([
    new Promise(r => srv.once('exit', r)),
    sleep(5_000),
  ]);
  try { rmSync(dataDir, { recursive: true, force: true }); } catch { /* best effort */ }
}
console.log(failures === 0 ? 'smoke: PASS' : `smoke: ${failures} check(s) FAILED`);
process.exit(failures === 0 ? 0 : 1);
