// Manual REAL-Devin smoke — Devin-agent-runtime acceptance (§8).
// Boots the real server with the devin backend and drives ONE devin
// engine run end-to-end: task → run → session → collect → ACU usage.
//
// ⚠️  THIS SPENDS REAL ACU on the configured Devin account. ⚠️
// It refuses to run unless ALL of these are set:
//   SHOS_EXEC_DEVIN_API_KEY, SHOS_EXEC_DEVIN_ORG_ID     — credentials
//   SHOS_DEVIN_SMOKE_REPO=owner/repo                   — a repo Devin can work on
//   SHOS_DEVIN_SMOKE_CONFIRM=I_ACCEPT_ACU_SPEND        — typed consent
// Optional: SHOS_EXEC_DEVIN_MAX_ACU (session cap, default 2 keeps cost bounded).
// Run:  node apps/server/scripts/devin-smoke.mjs
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const serverDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3419;
const BASE = `http://127.0.0.1:${PORT}`;
const dataDir = mkdtempSync(join(tmpdir(), 'shos-devin-smoke-'));

if (process.env.SHOS_DEVIN_SMOKE_CONFIRM !== 'I_ACCEPT_ACU_SPEND') {
  console.error(
    'REFUSED — this script spends REAL Devin ACU.\n' +
    'Re-run with:  SHOS_DEVIN_SMOKE_CONFIRM=I_ACCEPT_ACU_SPEND ' +
    'SHOS_DEVIN_SMOKE_REPO=owner/repo node apps/server/scripts/devin-smoke.mjs');
  process.exit(1);
}
if (!process.env.SHOS_EXEC_DEVIN_API_KEY || !process.env.SHOS_EXEC_DEVIN_ORG_ID) {
  console.error('REFUSED — SHOS_EXEC_DEVIN_API_KEY and SHOS_EXEC_DEVIN_ORG_ID are required.');
  process.exit(1);
}
const repoSlug = process.env.SHOS_DEVIN_SMOKE_REPO;
if (!repoSlug || !/^[\w.-]+\/[\w.-]+$/.test(repoSlug)) {
  console.error('REFUSED — SHOS_DEVIN_SMOKE_REPO=owner/repo is required (a repo Devin may work on).');
  process.exit(1);
}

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

console.log('devin-smoke: REAL Devin ACU will be consumed on repo', repoSlug);
const srv = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
  cwd: serverDir,
  env: {
    ...process.env,
    SHOS_PORT: String(PORT), SHOS_DATA_DIR: dataDir,
    SHOS_EXEC_BACKEND: 'devin',
    SHOS_EXEC_DEVIN_MAX_ACU: process.env.SHOS_EXEC_DEVIN_MAX_ACU ?? '2',
    SHOS_EXEC_POLL_TIMEOUT_MS: '5000',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
srv.stderr.on('data', d => process.stderr.write(d));

try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    await sleep(500);
    try { up = (await fetch(`${BASE}/api/health`)).ok; } catch { /* not up yet */ }
  }
  if (!up) { console.error('FAIL  server did not start'); process.exit(1); }
  console.log('devin-smoke: server up');

  const cfg = (await api('GET', '/api/executions/config')).body;
  check('devin backend configured', cfg?.devinConfigured === true);

  const p = (await api('POST', '/api/projects', { name: 'DevinSmoke' })).body;
  check('project created', !!p?.id);
  const repo = (await api('POST', `/api/projects/${p.id}/repositories`,
    { name: 'app', kind: 'git_remote', locator: repoSlug })).body;
  check('git_remote repo registered', !!repo?.id, JSON.stringify(repo));

  // Per-agent budget — internal allocation on the shared account.
  const pol = (await api('POST', '/api/usage/policies',
    { scope: 'agent', scopeId: 'builder', metric: 'acus', maxValue: 10 })).body;
  check('builder ACU budget set', !!pol?.id, JSON.stringify(pol));

  const t = (await api('POST', `/api/projects/${p.id}/tasks`, {
    title: 'Smoke: add a one-line note to README',
    description: `In repository ${repoSlug}, append one line "devin-smoke was here" to the README and open a PR.`,
    assignedAgent: 'builder',
    acceptanceCriteria: ['a change was made in the repo'],
  })).body;
  check('task created', !!t?.id);

  const run = (await api('POST', `/api/tasks/${t.id}/run`,
    { engine: 'devin', confirmed: true })).body;
  check('devin run accepted', !!run?.id, JSON.stringify(run));
  check('run engine is devin', run?.engine === 'devin', `engine=${run?.engine}`);

  // The Devin session exists and carries our repo + tags.
  const sessions = (await api('GET', `/api/projects/${p.id}/executions`)).body;
  check('execution session recorded', sessions?.length === 1);
  const sess = sessions?.[0];
  check('session bound to repo', sess?.repoId === repo?.id);

  // Poll the run — real Devin sessions take minutes, not seconds.
  let final = null;
  for (let i = 0; i < 240; i++) {
    await sleep(5000);
    const r = (await api('GET', `/api/runs/${run.id}`)).body;
    if (r && r.status !== 'running') { final = r; break; }
  }
  check('run reached a terminal state', !!final, 'still running after 20min');
  console.log(`devin-smoke: run finished '${final?.status}' — ${final?.summary || final?.error || ''}`);

  // ACU was recorded against the builder agent — actual or honestly unavailable.
  const usage = (await api('GET', `/api/projects/${p.id}/usage`)).body;
  const acuRows = (usage?.records ?? []).filter(r => r.kind === 'devin_acu');
  check('ACU usage recorded for the session', acuRows.length >= 1);
  if (acuRows.length) {
    console.log(`devin-smoke: ACU ${acuRows[0].units} (source: ${acuRows[0].metricSource})`);
    check('ACU attributed to builder', acuRows[0].agentId === 'builder');
  }
  const agents = (await api('GET', '/api/usage/agents')).body;
  const builder = agents?.find(a => a.agentId === 'builder');
  console.log(`devin-smoke: builder allocated=${builder?.allocatedAcu} used=${builder?.usedAcu} remaining=${builder?.remainingAcu}`);

  const taskAfter = (await api('GET', `/api/tasks/${t.id}`)).body;
  console.log(`devin-smoke: task '${taskAfter?.status}' — review/approve in the UI to accept the result`);
} finally {
  srv.kill();
  await new Promise(r => srv.once('exit', r));
  rmSync(dataDir, { recursive: true, force: true });
}
console.log(failures ? `\n${failures} check(s) FAILED` : '\ndevin-smoke PASS — real ACU was consumed');
process.exit(failures ? 1 : 0);
