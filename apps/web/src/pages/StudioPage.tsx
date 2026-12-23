import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, ApiError } from '../api/client';
import { engineLabel, friendlyError, sessionStatusLabel, taskStatusLabel } from '../labels';
import { useApp } from '../store/useApp';
import AgentInspector from '../components/AgentInspector';
import DiffViewer from '../components/DiffViewer';
import type { AgentRun, AgentTask, ExecutionSession, QualityVerdict } from '@shos/shared';

// Professional Workspace (Blueprint §3.6): three panels — navigation
// (tasks + sessions), a detail/center workbench, and a right inspector
// showing the owning agent's skills, tools and pending decisions.

type Sel = { kind: 'task' | 'session'; id: string };

export default function StudioPage() {
  const { currentProjectId, tasks, executions, agents, refreshProject } = useApp();
  const [sel, setSel] = useState<Sel | null>(null);
  const [session, setSession] = useState<ExecutionSession | null>(null);
  const [sessionDiff, setSessionDiff] = useState<string | null>(null);
  const [taskRuns, setTaskRuns] = useState<AgentRun[]>([]);
  const [verdict, setVerdict] = useState<QualityVerdict | null>(null);
  const [sessionTab, setSessionTab] = useState<'summary' | 'changes' | 'checks' | 'technical'>('summary');
  const [verifyCmds, setVerifyCmds] = useState<string[]>([]);
  const [verifyCmd, setVerifyCmd] = useState('');
  const [msg, setMsg] = useState('');
  const [backend, setBackend] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  // Deep link — /studio?session=<id> preselects a session (used by the
  // agent inspector's session history rows).
  const [params] = useSearchParams();
  useEffect(() => {
    const sid = params.get('session');
    if (sid) setSel({ kind: 'session', id: sid });
  }, [params]);

  useEffect(() => {
    api.execConfig().then(c => {
      setVerifyCmds(c.verifyCommands);
      setVerifyCmd(c.verifyCommands[0] ?? '');
      setBackend(c.backend);
    }).catch(() => {});
  }, []);

  // Live-refresh the selected session (GET refreshes status server-side).
  useEffect(() => {
    if (sel?.kind !== 'session') { setSession(null); return; }
    let dead = false;
    const load = () => api.getExecution(sel.id)
      .then(s => { if (!dead) setSession(s); }).catch(() => {});
    load();
    const iv = setInterval(load, 4000);
    return () => { dead = true; clearInterval(iv); };
  }, [sel?.kind, sel?.id]);

  // Load the collected .diff artifact (R3) — exists only after collect()
  // pulled a real patch from the PR. Absence is honest: diff stays null.
  useEffect(() => {
    if (sel?.kind !== 'session') { setSessionDiff(null); return; }
    api.getExecutionDiff(sel.id)
      .then(d => setSessionDiff(d.content))
      .catch(() => setSessionDiff(null));
  }, [sel?.kind, sel?.id, session?.status]);

  // Run history for the selected task (R3 — workforce observability).
  useEffect(() => {
    if (sel?.kind !== 'task') { setTaskRuns([]); return; }
    api.taskRuns(sel.id).then(setTaskRuns).catch(() => setTaskRuns([]));
  }, [sel?.kind, sel?.id]);

  // A newly-selected session always opens on the summary tab.
  useEffect(() => { setSessionTab('summary'); setVerdict(null); }, [sel?.id]);

  const task = sel?.kind === 'task' ? tasks.find(t => t.id === sel.id) ?? null : null;
  const focusAgent = useMemo(() => {
    const agentId = sel?.kind === 'session' ? session?.agentId : task?.assignedAgent;
    return agents.find(a => a.id === agentId) ?? null;
  }, [sel, session, task, agents]);

  if (!currentProjectId) {
    return <div><h1 className="page-title">Studio</h1><p className="empty">Select a project first.</p></div>;
  }

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true); setErr('');
    try { await fn(); await refreshProject(); }
    catch (e) { setErr(friendlyError(e)); }
    finally { setBusy(false); }
  };

  const active = ['dispatched', 'running'];
  return (
    <div className="studio">
      {/* ── left: navigation ─────────────────────────────────────────── */}
      <div className="studio-left">
        <h4>AI worker sessions</h4>
        {executions.map(s => (
          <div key={s.id}
            className={`studio-nav-item ${sel?.kind === 'session' && sel.id === s.id ? 'active' : ''}`}
            onClick={() => setSel({ kind: 'session', id: s.id })}>
            <span className={`badge ${s.status}`}>{sessionStatusLabel(s.status)}</span>
            <div>
              <div className="mono">{s.id.slice(0, 16)}…</div>
              <div className="dim">{engineLabel(s.backend)} · {s.agentId}</div>
            </div>
          </div>
        ))}
        {executions.length === 0 && <div className="dim">No AI work yet — open a task on the board and press Run.</div>}
        <h4>Tasks</h4>
        {tasks.map(t => (
          <div key={t.id}
            className={`studio-nav-item ${sel?.kind === 'task' && sel.id === t.id ? 'active' : ''}`}
            onClick={() => setSel({ kind: 'task', id: t.id })}>
            <span className={`badge ${t.status}`}>{taskStatusLabel(t.status)}</span>
            <div>
              <div>{t.title}</div>
              <div className="dim">{t.assignedAgent}</div>
            </div>
          </div>
        ))}
        {tasks.length === 0 && <div className="dim">No tasks.</div>}
      </div>

      {/* ── center: detail workbench ─────────────────────────────────── */}
      <div className="studio-center">
        {err && <div className="card error-banner">{err}</div>}
        {!sel && <div className="empty">Select a session or task on the left.</div>}

        {sel?.kind === 'session' && session && (
          <div>
            <h1 className="page-title">AI worker <span className="mono">{session.id.slice(0, 16)}…</span></h1>
            <p className="page-sub">
              <span className={`badge ${session.status}`}>{sessionStatusLabel(session.status)}</span>{' '}
              <span className="badge">{engineLabel(session.backend)}</span>{' '}
              {session.remotePending &&
                <span className="badge failed">remote may still be running</span>}{' '}
              <span className="mono">{session.dispatchId ?? 'no dispatch id'}</span>{' '}
              {session.runId?.startsWith('http') &&
                <a href={session.runId} target="_blank" rel="noreferrer">open in Devin ↗</a>}
            </p>

            <div className="toolbar">
              <button disabled={busy} onClick={() => act(async () => {
                setSession(await api.getExecution(session.id));
              })}>⟳ Refresh</button>
              {session.status === 'awaiting_collection' && (
                <button disabled={busy} onClick={() => act(async () => {
                  setSession(await api.collectExecution(session.id));
                })}>Collect result</button>
              )}
              {active.includes(session.status) && (
                <button disabled={busy} className="danger" onClick={() => act(async () => {
                  setSession(await api.cancelExecution(session.id));
                })}>Cancel</button>
              )}
              {session.worktree && verifyCmds.length > 0 && (
                <>
                  <select value={verifyCmd} onChange={e => setVerifyCmd(e.target.value)}>
                    {verifyCmds.map(c => <option key={c}>{c}</option>)}
                  </select>
                  <button disabled={busy} onClick={() => act(async () => {
                    setSession(await api.verifyExecution(session.id, verifyCmd));
                  })}>Verify</button>
                </>
              )}
            </div>

            {session.backend === 'devin' && backend === 'devin'
              && active.includes(session.status) && (
              <div className="toolbar">
                <input placeholder="message the Devin session…" value={msg}
                  onChange={e => setMsg(e.target.value)} style={{ flex: 1 }} />
                <button disabled={busy || !msg.trim()} onClick={() => act(async () => {
                  await api.sendExecutionMessage(session.id, msg.trim()); setMsg('');
                })}>Send</button>
              </div>
            )}

            <div className="toolbar" style={{ marginBottom: 10 }}>
              {(['summary', 'changes', 'checks', 'technical'] as const).map(t => (
                <button key={t} className={sessionTab === t ? 'primary' : ''}
                  onClick={() => setSessionTab(t)}>
                  {{ summary: 'Summary', changes: 'Code changes', checks: 'Checks', technical: 'Technical' }[t]}
                </button>
              ))}
            </div>

            {sessionTab === 'summary' && (
              <>
                {session.status === 'failed' && session.remoteStatusDetail && (
                  <div className="card" style={{ borderColor: 'var(--danger, #b55)' }}>
                    <h3>Why it failed</h3>
                    <pre className="mono-block">remote: {session.remoteStatusDetail}</pre>
                  </div>
                )}
                <div className="card">
                  <h3>Result</h3>
                  {session.resultSummary
                    ? <pre className="mono-block">{session.resultSummary}</pre>
                    : <div className="dim">
                        {active.includes(session.status)
                          ? 'The worker is still going — results land here when it finishes.'
                          : 'No result was reported.'}
                      </div>}
                </div>
                <div className="card">
                  <h3>What this worker was asked to do</h3>
                  <pre className="mono-block">{session.instructions}</pre>
                </div>
              </>
            )}

            {sessionTab === 'changes' && (
              <>
                {session.pullRequests.length > 0 && (
                  <div className="card">
                    <h3>Pull requests</h3>
                    {session.pullRequests.map(pr => (
                      <div key={pr.url} style={{ fontSize: 13, margin: '4px 0' }}>
                        <a href={pr.url} target="_blank" rel="noreferrer">{pr.url}</a>
                        {pr.state && <span className="badge" style={{ marginLeft: 8 }}>{pr.state}</span>}
                        {pr.checkStatus && (
                          <span className={`badge ${pr.checkStatus === 'FAILURE' ? 'failed' : pr.checkStatus === 'SUCCESS' ? 'completed' : 'in_progress'}`}
                            style={{ marginLeft: 4 }} title="CI checks (gh pr view statusCheckRollup)">
                            CI {pr.checkStatus}
                          </span>
                        )}
                        {(pr.additions !== undefined || pr.deletions !== undefined) && (
                          <span className="dim" style={{ marginLeft: 8 }}>
                            +{pr.additions ?? '?'}/-{pr.deletions ?? '?'} · {pr.changedFiles ?? '?'} file(s)
                          </span>
                        )}
                        {pr.title && <div className="dim" style={{ fontSize: 12 }}>{pr.title}</div>}
                      </div>
                    ))}
                  </div>
                )}
                {sessionDiff
                  ? <DiffViewer text={sessionDiff} title="Real diff (gh pr diff)" />
                  : session.diffSummary
                    ? <DiffViewer text={session.diffSummary} title="Code changes" />
                    : <div className="card dim">No code changes reported.</div>}
                {session.worktree && (
                  <div className="card"><h3>Workspace</h3>
                    <span className="mono">{session.worktree}</span></div>
                )}
              </>
            )}

            {sessionTab === 'checks' && (
              <>
                {session.verifyCommand ? (
                  <div className="card"><h3>Verify — {session.verifyCommand}
                    <span className={`badge ${session.verifyStatus}`} style={{ marginLeft: 8 }}>
                      {session.verifyStatus}</span></h3>
                    <pre className="mono-block">{session.verifyOutput || '(no output)'}</pre></div>
                ) : (
                  <div className="card dim">
                    No checks run yet{session.worktree && verifyCmds.length > 0
                      ? ' — pick a command above and press Verify.'
                      : '.'}
                  </div>
                )}
              </>
            )}

            {sessionTab === 'technical' && (
              <div className="card"><h3>Raw session record</h3>
                <pre className="mono-block">{JSON.stringify({
                  id: session.id,
                  dispatchId: session.dispatchId,
                  runId: session.runId,
                  agentId: session.agentId,
                  taskId: session.taskId,
                  backend: session.backend,
                  status: session.status,
                  remoteStatusDetail: session.remoteStatusDetail || undefined,
                  pullRequests: session.pullRequests.length ? session.pullRequests : undefined,
                  repoId: session.repoId,
                  worktree: session.worktree,
                  createdAt: session.createdAt,
                  updatedAt: session.updatedAt,
                }, null, 2)}</pre></div>
            )}
          </div>
        )}

        {sel?.kind === 'task' && task && (
          <div>
            <h1 className="page-title">{task.title}</h1>
            <p className="page-sub">
              <span className={`badge ${task.status}`}>{taskStatusLabel(task.status)}</span>{' '}
              <span className="mono">{task.assignedAgent}</span>{' '}
              · created {new Date(task.createdAt).toLocaleString()}
            </p>
            {(task.status === 'review' || task.status === 'completed') && (
              <div className="toolbar" style={{ marginBottom: 10 }}>
                <button disabled={busy} onClick={() => act(async () => {
                  const r = await api.qualityReview(task.id);
                  setVerdict(r.verdict);
                })}>⚖ Evaluator quality review</button>
                <span className="dim" style={{ fontSize: 12 }}>
                  scores the real artifacts — advisory, you still decide
                </span>
              </div>
            )}
            {verdict && (
              <div className="card">
                <h3>Evaluator verdict — {verdict.score}/5
                  <span className={`badge ${verdict.recommendation === 'approve' ? 'completed' : 'needs_approval'}`}
                    style={{ marginLeft: 8 }}>{verdict.recommendation.replace('_', ' ')}</span>
                </h3>
                {verdict.criteria.map((c, i) => (
                  <div key={i} className="row-line">
                    <span className={`badge ${c.verdict === 'met' ? 'completed' : c.verdict === 'partial' ? 'pending' : 'failed'}`}>
                      {c.verdict}
                    </span>
                    <span className="grow">{c.criterion}{c.note ? ` — ${c.note}` : ''}</span>
                  </div>
                ))}
                {verdict.weaknesses.length > 0 && (
                  <div style={{ marginTop: 6 }}>
                    <div className="dim" style={{ fontSize: 12 }}>Weaknesses</div>
                    {verdict.weaknesses.map((w, i) => <div key={i} className="dim">• {w}</div>)}
                  </div>
                )}
                {verdict.summary && <pre className="mono-block" style={{ marginTop: 6 }}>{verdict.summary}</pre>}
              </div>
            )}
            <div className="card"><h3>Description</h3>
              <pre className="mono-block">{task.description || '(none)'}</pre></div>
            <div className="card"><h3>Runs</h3>
              {taskRuns.map(r => (
                <div className="row-line" key={r.id}>
                  <span className={`badge ${r.status === 'completed' ? 'completed' : r.status === 'running' ? 'in_progress' : 'failed'}`}>
                    {r.status}
                  </span>
                  <span className="mono dim">{r.id.slice(0, 16)}… · {r.engine}{r.demo ? ' · DEMO' : ''}</span>
                  <span className="dim">{r.iterations} iter · {r.artifactsWritten} artifact(s){r.error ? ` · ${r.error.slice(0, 60)}` : ''}</span>
                </div>
              ))}
              {taskRuns.length === 0 && <div className="dim">no runs yet</div>}
            </div>
            <div className="card"><h3>Execution sessions</h3>
              {executions.filter(e => e.taskId === task.id).map(s => (
                <div className="row-line" key={s.id} style={{ cursor: 'pointer' }}
                  onClick={() => setSel({ kind: 'session', id: s.id })}>
                  <span className={`badge ${s.status}`}>{sessionStatusLabel(s.status)}</span>
                  <span className="mono">{s.id.slice(0, 16)}…</span>
                  <span className="dim">{engineLabel(s.backend)}</span>
                </div>
              ))}
              {executions.filter(e => e.taskId === task.id).length === 0 &&
                <div className="dim">none delegated</div>}
            </div>
            <div className="card"><h3>Dependencies</h3>
              {(task.dependencies ?? []).length === 0
                ? <div className="dim">none</div>
                : (task.dependencies ?? []).map(d => <div className="mono" key={d}>{d}</div>)}
            </div>
          </div>
        )}
      </div>

      {/* ── right: agent inspector ───────────────────────────────────── */}
      <div className="studio-right">
        <AgentInspector agent={focusAgent} />
      </div>
    </div>
  );
}
