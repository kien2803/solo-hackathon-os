import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../store/useApp';
import { api, pollRun, ApiError } from '../api/client';
import { engineLabel, friendlyError, nextActionTitle, runStatusLabel, sessionStatusLabel } from '../labels';
import { runNextWithConfirm } from '../run-helpers';
import { deriveNextAction } from '@shos/shared';
import type { Advisory, AgentRun, ExecutionSession, ProviderInfo } from '@shos/shared';

// M13 — one screen to operate the whole AI team: the next best action,
// pending decisions, live runs and external execution sessions, agent
// health, and the audit trail. It deliberately reuses the same APIs and
// decision logic as the rest of the app — this is a surface, not a
// second brain.

export default function CommandCenter() {
  const {
    projects, currentProjectId, tasks, agents, events, approvals, artifacts,
    executions, refreshProject, setError,
  } = useApp();
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const [advisories, setAdvisories] = useState<Advisory[]>([]);
  const [provider, setProvider] = useState<ProviderInfo | null>(null);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [goalInput, setGoalInput] = useState('');

  const project = projects.find(p => p.id === currentProjectId);

  useEffect(() => {
    api.providerInfo().then(setProvider).catch(() => {});
  }, []);
  useEffect(() => {
    if (project) api.projectRuns(project.id).then(setRuns).catch(() => {});
  }, [currentProjectId, tasks.length]);
  // R4: the advisor's anomaly scan — refreshed alongside run state.
  useEffect(() => {
    if (project) api.advisories(project.id)
      .then(r => setAdvisories(r.advisories)).catch(() => {});
  }, [currentProjectId, tasks.length, approvals.length, executions.length]);

  const nextAction = deriveNextAction({
    tasks, approvals, artifacts,
    isAgentUnavailable: id => agents.some(a => a.id === id && a.status === 'paused'),
  });

  const pendingApprovals = approvals.filter(a => a.status === 'pending');
  const activeRuns = runs.filter(r => r.status === 'running');
  const activeSessions = executions.filter(s =>
    ['dispatched', 'running', 'awaiting_collection'].includes(s.status));
  const recentSessions = executions.filter(s =>
    !['dispatched', 'running', 'awaiting_collection'].includes(s.status)).slice(0, 5);
  const working = agents.filter(a => a.status === 'working');
  const paused = agents.filter(a => a.status === 'paused');

  const act = async (key: string, fn: () => Promise<void>) => {
    setBusy(key); setMessage('');
    try { await fn(); await refreshProject(); if (project) setRuns(await api.projectRuns(project.id)); }
    catch (e) { setError(friendlyError(e)); }
    finally { setBusy(''); }
  };

  const runNext = () => act('run-next', async () => {
    const accepted = await runNextWithConfirm(project!);
    if (!accepted) return; // founder declined the billed-work confirm
    const finished = await pollRun(accepted.id);
    setMessage(`Run ${finished.id} finished: ${runStatusLabel(finished.status)}.`);
  });

  const kickoff = () => act('kickoff', async () => {
    const r = await api.dreamerKickoff(project!.id);
    setMessage(r.created ? 'Guided workflow created.' : 'Workflow already exists.');
  });

  const proposePlan = () => act('decompose', async () => {
    const r = await api.decomposeGoal(project!.id, goalInput.trim());
    const n = r.plan.tasks.length;
    setGoalInput('');
    setMessage(`Plan proposed — ${n} task(s) suggested. Review and approve it in My Decisions.`);
  });

  const sessionAction = (s: ExecutionSession, action: 'collect' | 'cancel' | 'verify') =>
    act(`${action}:${s.id}`, async () => {
      const updated =
        action === 'collect' ? await api.collectExecution(s.id)
        : action === 'cancel' ? await api.cancelExecution(s.id)
        : await api.verifyExecution(s.id);
      setMessage(
        action === 'verify'
          ? `Verify ${updated.verifyCommand} → ${updated.verifyStatus} (unverified evidence recorded).`
          : action === 'collect'
            ? 'Session collected — result imported as a labelled artifact. The task still needs your review.'
            : 'Session cancelled.');
    });

  if (!project) return null;

  return (
    <div className="overview-page">
      <div className="overview-heading">
        <div>
          <div className="eyebrow">COMMAND CENTER</div>
          <h1 className="page-title">Operate your AI team</h1>
          <p className="page-sub">
            Everything the team is doing or waiting for, in one place.
            {provider?.demo && <> <b>Demo Mode is on</b> — output is labelled sample data.</>}
          </p>
        </div>
      </div>
      {message && <div className="success-note" role="status">{message}</div>}

      <section className={`next-action-card ${nextAction.kind === 'run_next' || nextAction.kind === 'start_workflow' ? '' : 'attention'}`}>
        <div className="next-action-copy">
          <div className="eyebrow">NEXT ACTION</div>
          <h2>{nextActionTitle(nextAction.kind)}</h2>
          <p>
            {nextAction.kind === 'review_decisions' && `${nextAction.pendingApprovals} decision(s) are blocking the team.`}
            {nextAction.kind === 'inspect_failures' && `${nextAction.failedTasks} task(s) failed — inspect before retrying.`}
            {nextAction.kind === 'start_workflow' && 'No guided workflow yet — kick off the five-stage Dreamer sequence.'}
            {nextAction.kind === 'run_next' && 'One eligible task is ready to run.'}
            {nextAction.kind === 'work_in_progress' && 'An agent is working — watch runs below.'}
            {nextAction.kind === 'check_readiness' && 'Planned work is done — run a readiness check.'}
            {nextAction.kind === 'up_to_date' && 'Nothing is queued. Add a task or adjust the goal.'}
          </p>
        </div>
        {nextAction.kind === 'start_workflow' && (
          <button className="primary action-button" disabled={busy === 'kickoff'} onClick={kickoff}>
            {busy === 'kickoff' ? 'Starting…' : 'Start workflow'}
          </button>
        )}
        {nextAction.kind === 'run_next' && (
          <button className="primary action-button" disabled={busy === 'run-next'} onClick={runNext}>
            {busy === 'run-next' ? 'Running…' : 'Run next task'}
          </button>
        )}
        {nextAction.kind === 'review_decisions' && <Link className="button-link primary" to="/approvals">Review decisions</Link>}
        {nextAction.kind === 'inspect_failures' && <Link className="button-link primary" to="/tasks">Open tasks</Link>}
      </section>

      {advisories.length > 0 && (
        <div className="card" style={{ marginBottom: 14 }}>
          <div className="section-heading">
            <div><div className="eyebrow">WATCH — the advisor found {advisories.length} thing(s)</div></div>
            <button disabled={busy === 'broadcast'} onClick={() => act('broadcast', async () => {
              const r = await api.broadcastAdvisories(project!.id);
              setMessage(r.posted
                ? 'Advisor findings posted to the team board.'
                : 'Board is already up to date with these findings.');
            })}>{busy === 'broadcast' ? 'Posting…' : 'Report to team board'}</button>
          </div>
          {advisories.slice(0, 6).map(a => (
            <div className="list-row" key={a.id}>
              <span className={`badge ${a.severity === 'critical' ? 'failed' : a.severity === 'warning' ? 'needs_approval' : ''}`}>
                {a.severity}
              </span>
              <span className="grow">
                {a.title}
                <div className="dim" style={{ fontSize: 12 }}>{a.suggestedAction}</div>
              </span>
              {a.refs.sessionId && <Link to={`/studio?session=${a.refs.sessionId}`}>Open</Link>}
              {a.refs.taskId && !a.refs.sessionId && <Link to="/tasks">Open</Link>}
              {a.refs.approvalId && <Link to="/approvals">Review</Link>}
            </div>
          ))}
        </div>
      )}

      <div className="card" style={{ marginBottom: 14 }}>
        <div className="eyebrow">NEW WORK</div>
        <div className="toolbar">
          <input
            placeholder="Tell the team what to build…"
            value={goalInput}
            onChange={e => setGoalInput(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && goalInput.trim() && busy !== 'decompose') proposePlan(); }}
            style={{ flex: 1 }}
          />
          <button className="primary" disabled={busy === 'decompose' || !goalInput.trim()}
            onClick={proposePlan}>
            {busy === 'decompose' ? 'Planning…' : 'Plan it'}
          </button>
        </div>
        <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>
          The team drafts a task plan — nothing runs until you approve it in My Decisions.
        </div>
      </div>

      <div className="grid cols-2 mt">
        <div className="card">
          <div className="section-heading">
            <div><div className="eyebrow">LIVE</div><h2>Runs &amp; workers</h2></div>
            <Link to="/activity">Timeline →</Link>
          </div>
          {activeRuns.map(r => (
            <div className="list-row" key={r.id}>
              <span className="badge in_progress">running</span>
              <span className="grow">{r.agentId} · {r.provider}{r.demo ? ' · DEMO' : ''}</span>
              <span className="mono dim">{r.iterations} iter</span>
            </div>
          ))}
          {activeSessions.map(s => (
            <div className="list-row" key={s.id}>
              <span className={`badge ${s.status === 'awaiting_collection' ? 'needs_approval' : 'in_progress'}`}>
                {sessionStatusLabel(s.status)}
              </span>
              <span className="grow">
                AI worker · {engineLabel(s.backend)}{s.backend === 'demo' ? ' · DEMO' : ''}
                {s.worktree ? '' : ' · no workspace'}
              </span>
              {s.status === 'awaiting_collection' && (
                <button disabled={!!busy} onClick={() => sessionAction(s, 'collect')}>Collect</button>
              )}
              {s.status === 'awaiting_collection' && s.worktree && (
                <button disabled={!!busy} onClick={() => sessionAction(s, 'verify')}>Verify</button>
              )}
              {(s.status === 'dispatched' || s.status === 'running') && (
                <button disabled={!!busy} onClick={() => sessionAction(s, 'cancel')}>Cancel</button>
              )}
            </div>
          ))}
          {activeRuns.length === 0 && activeSessions.length === 0 && (
            <div className="guided-empty">Nothing is running right now.</div>
          )}
          {recentSessions.length > 0 && (
            <>
              <div className="eyebrow" style={{ marginTop: 12 }}>RECENT SESSIONS</div>
              {recentSessions.map(s => (
                <div className="list-row" key={s.id}>
                  <span className={`badge ${s.status === 'completed' ? 'completed' : 'failed'}`}>{sessionStatusLabel(s.status)}</span>
                  <span className="grow mono dim">{engineLabel(s.backend)}{s.verifyStatus ? ` · checks ${s.verifyStatus}` : ''}</span>
                  <span className="dim">{new Date(s.updatedAt).toLocaleString()}</span>
                </div>
              ))}
            </>
          )}
        </div>

        <div className="card">
          <div className="section-heading">
            <div><div className="eyebrow">BLOCKED ON YOU</div><h2>Decisions</h2></div>
            <Link to="/approvals">View all →</Link>
          </div>
          {pendingApprovals.slice(0, 6).map(a => (
            <div className="list-row" key={a.id}>
              <span className="badge needs_approval">{a.type.replace('_', ' ')}</span>
              <span className="grow">{a.title}</span>
              <Link to="/approvals">Review</Link>
            </div>
          ))}
          {pendingApprovals.length === 0 && <div className="guided-empty">No decisions waiting.</div>}
        </div>
      </div>

      <div className="grid cols-2 mt">
        <div className="card">
          <div className="section-heading">
            <div><div className="eyebrow">TEAM</div><h2>Agents</h2></div>
            <Link to="/agents">Manage →</Link>
          </div>
          <div className="list-row"><span className="badge in_progress">{working.length} working</span><span className="grow dim">{working.map(a => a.name).join(', ') || '—'}</span></div>
          <div className="list-row"><span className="badge pending">{paused.length} paused</span><span className="grow dim">{paused.map(a => a.name).join(', ') || '—'}</span></div>
          <div className="list-row"><span className="badge">{agents.length} total</span><span className="grow dim">provider: {provider?.name ?? '…'}{provider?.demo ? ' (demo)' : ''}</span></div>
        </div>
        <div className="card">
          <div className="section-heading">
            <div><div className="eyebrow">AUDIT</div><h2>Recent events</h2></div>
            <Link to="/activity">All events →</Link>
          </div>
          <div className="timeline">
            {events.slice(0, 6).map(ev => (
              <div className="tl-item" key={ev.id}>
                {ev.message}
                <div className="tl-meta">{ev.actor} · {ev.type} · {new Date(ev.createdAt).toLocaleString()}</div>
              </div>
            ))}
            {events.length === 0 && <div className="guided-empty">No events yet.</div>}
          </div>
        </div>
      </div>
    </div>
  );
}
