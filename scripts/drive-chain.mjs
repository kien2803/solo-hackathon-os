// One-off: drive a project's pending review gates + task chain through
// real backend runs until nothing is left. For manual verification only —
// the founder ordered a full-chain real test. Run: node scripts/drive-chain.mjs <projectId>
const API = 'http://127.0.0.1:3210/api';
const PID = process.argv[2];
if (!PID) { console.error('usage: drive-chain.mjs <projectId>'); process.exit(1); }

const j = async (path, opts) => {
  const r = await fetch(API + path, opts);
  const t = await r.text();
  let d; try { d = JSON.parse(t); } catch { d = t; }
  return { ok: r.ok, status: r.status, d };
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const post = (path, body) => j(path, {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

const deadline = Date.now() + 90 * 60 * 1000; // 90 min hard cap
for (let iter = 0; iter < 30 && Date.now() < deadline; iter++) {
  // 1) approve every pending task_review
  const approvals = (await j(`/projects/${PID}/approvals`)).d;
  for (const a of approvals.filter(x => x.status === 'pending' && x.type === 'task_review')) {
    const r = await post(`/approvals/${a.id}/decide`, {
      decision: 'approved', resolution: 'Full-chain real-run verification (founder-ordered)',
    });
    console.log(`[approve] ${a.title} → ${r.status} ${r.d?.status || r.d?.code || ''}`);
  }

  // 2) if nothing pending, we're done
  const tasks = (await j(`/projects/${PID}/tasks`)).d;
  if (!tasks.some(t => t.status === 'pending')) { console.log('DONE: no pending tasks'); break; }

  // 3) run next ready task (real backend needs confirmed:true)
  const rn = await post(`/projects/${PID}/run-next`, { confirmed: true });
  if (!rn.ok) {
    console.log(`[run-next] ${rn.status} ${JSON.stringify(rn.d).slice(0, 160)} — retrying`);
    await sleep(15000); continue;
  }
  const run = rn.d;
  console.log(`[run] ${run.id} task=${run.taskId} engine=${run.engine} session=${run.executionSessionId || 'pending'}`);

  // 4) poll the run to terminal
  let status = 'running';
  for (let i = 0; i < 80 && status === 'running' && Date.now() < deadline; i++) {
    await sleep(30000);
    const r = (await j(`/runs/${run.id}`)).d;
    status = r.status;
    if (i % 4 === 0) console.log(`  … run ${status} (${i * 30}s) session=${r.executionSessionId || '-'}`);
  }
  console.log(`  run terminal: ${status}`);
}
console.log('driver finished');
