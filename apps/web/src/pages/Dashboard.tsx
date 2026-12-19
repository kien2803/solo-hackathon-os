import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../store/useApp';
import type { TaskStatus } from '@shos/shared';

const STATUS_ORDER: TaskStatus[] = [
  'in_progress', 'review', 'needs_approval', 'blocked', 'failed', 'pending', 'completed', 'cancelled',
];

export default function Dashboard() {
  const { projects, currentProjectId, tasks, agents, events, approvals, artifacts } = useApp();
  const project = projects.find(p => p.id === currentProjectId);

  const stats = useMemo(() => {
    const by = (s: TaskStatus) => tasks.filter(t => t.status === s).length;
    const done = by('completed');
    const active = tasks.filter(t => !['completed', 'cancelled'].includes(t.status)).length;
    return {
      total: tasks.length, done, active,
      pct: tasks.length ? Math.round((done / tasks.length) * 100) : 0,
      pendingApprovals: approvals.filter(a => a.status === 'pending').length,
      workingAgents: agents.filter(a => a.status === 'working').length,
    };
  }, [tasks, approvals, agents]);

  if (!project) return null;

  return (
    <div>
      <h1 className="page-title">{project.name}</h1>
      <p className="page-sub">{project.goal || project.description || 'No goal set yet.'}</p>

      <div className="grid cols-4">
        <div className="card"><div className="stat">{stats.active}</div><div className="stat-label">Active tasks</div></div>
        <div className="card"><div className="stat">{stats.done}<span className="dim" style={{ fontSize: 14 }}>/{stats.total}</span></div><div className="stat-label">Completed · {stats.pct}%</div></div>
        <div className="card"><div className="stat" style={{ color: stats.workingAgents ? 'var(--accent)' : undefined }}>{stats.workingAgents}<span className="dim" style={{ fontSize: 14 }}>/{agents.length}</span></div><div className="stat-label">Agents working</div></div>
        <div className="card"><div className="stat" style={{ color: stats.pendingApprovals ? 'var(--purple)' : undefined }}>{stats.pendingApprovals}</div><div className="stat-label">Pending approvals</div></div>
      </div>

      <div className="grid cols-2 mt">
        <div className="card">
          <h3>Task overview</h3>
          {STATUS_ORDER.map(s => {
            const list = tasks.filter(t => t.status === s);
            if (!list.length) return null;
            return (
              <div className="list-row" key={s}>
                <span className={`badge ${s}`}>{s}</span>
                <span className="grow dim">{list.length} task{list.length > 1 ? 's' : ''}</span>
                <span className="mono dim">{list.slice(0, 2).map(t => t.title).join(' · ')}{list.length > 2 ? ' …' : ''}</span>
              </div>
            );
          })}
          {tasks.length === 0 && <div className="empty">No tasks yet — <Link to="/tasks">open the Task Board</Link></div>}
        </div>

        <div className="card">
          <h3>Agent team</h3>
          {agents.map(a => (
            <div className="list-row" key={a.id}>
              <span className={`badge ${a.status}`}>{a.status}</span>
              <span className="grow"><b>{a.name}</b> <span className="dim">· {a.role}</span></span>
              {a.currentTaskId && <span className="mono dim">{a.currentTaskId.slice(0, 14)}…</span>}
            </div>
          ))}
        </div>

        <div className="card">
          <h3>Pending approvals</h3>
          {approvals.filter(a => a.status === 'pending').map(a => (
            <div className="list-row" key={a.id}>
              <span className="badge needs_approval">{a.type}</span>
              <span className="grow">{a.title}</span>
              <Link to="/approvals">review →</Link>
            </div>
          ))}
          {stats.pendingApprovals === 0 && <div className="empty">Nothing waiting for your decision.</div>}
        </div>

        <div className="card">
          <h3>Recent activity</h3>
          <div className="timeline">
            {events.slice(0, 8).map(ev => (
              <div className="tl-item" key={ev.id}>
                {ev.message}
                <div className="tl-meta">{ev.actor} · {ev.type} · {new Date(ev.createdAt).toLocaleString()}</div>
              </div>
            ))}
          </div>
          {events.length === 0 && <div className="empty">No activity yet.</div>}
        </div>
      </div>

      <div className="card mt">
        <h3>Recent artifacts</h3>
        {artifacts.slice(0, 6).map(a => (
          <div className="list-row" key={a.id}>
            <span className="badge">{a.type}</span>
            <span className="grow mono">{a.path}</span>
            <span className="mono dim">v{a.version} · {a.ownerAgent}</span>
            <span className={`badge ${a.status}`}>{a.status}</span>
          </div>
        ))}
        {artifacts.length === 0 && <div className="empty">No artifacts yet — agents register deliverables here.</div>}
      </div>
    </div>
  );
}
