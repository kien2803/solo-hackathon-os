import { useState } from 'react';
import { useApp } from '../store/useApp';
import { ApiError } from '../api/client';
import { friendlyError, taskStatusLabel } from '../labels';
import type { ApprovalRequest } from '@shos/shared';

export default function ApprovalsPage() {
  const { approvals, tasks, decideApproval } = useApp();
  const [err, setErr] = useState('');
  const [tab, setTab] = useState<'pending' | 'all'>('pending');

  const list = tab === 'pending' ? approvals.filter(a => a.status === 'pending') : approvals;
  const taskOf = (a: ApprovalRequest) => tasks.find(t => t.id === a.taskId);

  const decide = async (id: string, d: 'approved' | 'rejected' | 'changes_requested') => {
    setErr('');
    const resolution = d === 'approved' ? '' : (window.prompt('Resolution note (optional)') ?? '');
    try { await decideApproval(id, d, resolution); }
    catch (e) { setErr(friendlyError(e)); }
  };

  return (
    <div>
      <h1 className="page-title">Approval Center</h1>
      <p className="page-sub">
        Human-in-the-loop gate — nothing reaches <span className="badge completed">completed</span> without
        your decision here.
      </p>
      {err && <div className="error-banner">{err}</div>}
      <div className="toolbar">
        <button className={tab === 'pending' ? 'primary' : ''} onClick={() => setTab('pending')}>Pending</button>
        <button className={tab === 'all' ? 'primary' : ''} onClick={() => setTab('all')}>All</button>
      </div>

      {list.map(a => {
        const task = taskOf(a);
        return (
          <div className="card" key={a.id} style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
              <span className="badge">{a.type}</span>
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
                <button className="primary" onClick={() => decide(a.id, 'approved')}>
                  {a.type === 'task_review' ? 'Approve → completed' : 'Approve'}
                </button>
                <button onClick={() => decide(a.id, 'changes_requested')}>Request changes</button>
                <button className="danger" onClick={() => decide(a.id, 'rejected')}>Reject</button>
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
          {tab === 'pending' ? 'No pending decisions.' : 'No approval requests yet.'}
        </div>
      )}
    </div>
  );
}
