import { useState } from 'react';
import { useApp } from '../store/useApp';
import { ApiError } from '../api/client';
import { approvalTypeLabel, engineLabel, friendlyError, taskStatusLabel } from '../labels';
import { runNextWithConfirm } from '../run-helpers';
import type { ApprovalRequest } from '@shos/shared';

export default function ApprovalsPage() {
  const { approvals, tasks, projects, currentProjectId, decideApproval, refreshProject } = useApp();
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const [tab, setTab] = useState<'pending' | 'all'>('pending');

  const project = projects.find(p => p.id === currentProjectId);
  const list = tab === 'pending' ? approvals.filter(a => a.status === 'pending') : approvals;
  const taskOf = (a: ApprovalRequest) => tasks.find(t => t.id === a.taskId);

  const decide = async (id: string, d: 'approved' | 'rejected' | 'changes_requested') => {
    setErr(''); setNote('');
    const resolution = d === 'approved' ? '' : (window.prompt('Resolution note (optional)') ?? '');
    try { await decideApproval(id, d, resolution); }
    catch (e) { setErr(friendlyError(e)); }
  };

  /** One click for the common case: approve the review, then dispatch
   *  the next ready task. The human gate is still per-stage — this just
   *  removes the trip back to the task board. */
  const approveAndRunNext = async (a: ApprovalRequest) => {
    setErr(''); setNote(''); setBusy(a.id);
    let approved = false;
    try {
      await decideApproval(a.id, 'approved');
      approved = true;
      if (!project) { setNote('Approved.'); return; }
      const run = await runNextWithConfirm(project);
      await refreshProject();
      setNote(run
        ? `Approved — next run started (${engineLabel(run.engine)}): ${run.id}`
        : 'Approved.');
    } catch (e) {
      // The approval already landed if we got past decideApproval —
      // say so instead of making the failure look like it blocked it.
      setErr(!approved ? friendlyError(e)
        : e instanceof ApiError && e.code === 'NO_READY_TASK'
          ? 'Approved — no further task is ready to run yet.'
          : `Approved. Starting the next task failed: ${friendlyError(e)}`);
      await refreshProject().catch(() => {});
    } finally { setBusy(''); }
  };

  return (
    <div>
      <h1 className="page-title">Decisions waiting for you</h1>
      <p className="page-sub">
        The team pauses here — nothing counts as <span className="badge completed">done</span> until
        you approve it.
      </p>
      {err && <div className="error-banner">{err}</div>}
      {note && <div className="demo-notice" role="status">{note}</div>}
      <div className="toolbar">
        <button className={tab === 'pending' ? 'primary' : ''} onClick={() => setTab('pending')}>Waiting for you</button>
        <button className={tab === 'all' ? 'primary' : ''} onClick={() => setTab('all')}>All decisions</button>
      </div>

      {list.map(a => {
        const task = taskOf(a);
        return (
          <div className="card" key={a.id} style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
              <span className="badge">{approvalTypeLabel(a.type)}</span>
              <b style={{ fontSize: 15 }}>{a.title}</b>
              <span className="grow" />
              <span className={`badge ${a.status}`}>{a.status}</span>
            </div>
            <pre style={{
              fontFamily: 'inherit', fontSize: 13, whiteSpace: 'pre-wrap',
              color: 'var(--text-dim)', margin: '0 0 10px',
            }}>{a.description}</pre>
            {task && (
              <div className="mono dim" style={{ fontSize: 12, marginBottom: 10 }}>
                task: {task.title} · {taskStatusLabel(task.status)} · files: {task.artifacts.length}
              </div>
            )}
            {a.status === 'pending' ? (
              <div style={{ display: 'flex', gap: 8 }}>
                <button className="primary" disabled={busy === a.id} onClick={() => decide(a.id, 'approved')}>
                  {a.type === 'task_review' ? 'Approve — mark done' : 'Approve'}
                </button>
                {a.type === 'task_review' && (
                  <button disabled={busy === a.id} onClick={() => approveAndRunNext(a)}
                    title="Approve this stage and dispatch the next ready task in one step.">
                    {busy === a.id ? 'Working…' : 'Approve + run next'}
                  </button>
                )}
                <button disabled={busy === a.id} onClick={() => decide(a.id, 'changes_requested')}>Request changes</button>
                <button className="danger" disabled={busy === a.id} onClick={() => decide(a.id, 'rejected')}>Reject</button>
              </div>
            ) : (
              <div className="dim" style={{ fontSize: 12 }}>
                resolved by {a.resolvedBy} · {a.resolvedAt && new Date(a.resolvedAt).toLocaleString()}
                {a.resolution && <> · "{a.resolution}"</>}
              </div>
            )}
          </div>
        );
      })}
      {list.length === 0 && (
        <div className="empty">
          {tab === 'pending'
            ? 'Nothing is waiting for you — the team will pause here when it needs a decision.'
            : 'No decisions yet.'}
        </div>
      )}
    </div>
  );
}
