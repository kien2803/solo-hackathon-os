import { useState } from 'react';
import { useApp } from '../store/useApp';
import { api } from '../api/client';
import TaskModal from '../components/TaskModal';
import type { AgentTask, TaskStatus } from '@shos/shared';

const COLUMNS: { status: TaskStatus; label: string }[] = [
  { status: 'pending', label: 'Pending' },
  { status: 'in_progress', label: 'In Progress' },
  { status: 'review', label: 'Review' },
  { status: 'blocked', label: 'Blocked' },
  { status: 'failed', label: 'Failed' },
  { status: 'completed', label: 'Completed' },
];

export default function TaskBoard() {
  const { tasks, agents, projects, currentProjectId, refreshProject } = useApp();
  const [open, setOpen] = useState<AgentTask | null | 'new'>(null);
  const [showDone, setShowDone] = useState(false);
  const [scaffolding, setScaffolding] = useState(false);
  const project = projects.find(p => p.id === currentProjectId) ?? null;

  const scaffold = async () => {
    if (!project) return;
    setScaffolding(true);
    try {
      await api.scaffoldPipeline(project.id);
      await refreshProject();
    } finally {
      setScaffolding(false);
    }
  };

  const visible = (t: AgentTask) =>
    showDone || !['completed', 'cancelled'].includes(t.status);
  const agentName = (id: string) =>
    id === 'human' ? 'human' : agents.find(a => a.id === id)?.name ?? id;

  return (
    <div>
      <div className="toolbar">
        <h1 className="page-title" style={{ margin: 0 }}>Task Board</h1>
        <span className="grow" />
        <label className="dim" style={{ fontSize: 12 }}>
          <input type="checkbox" checked={showDone} onChange={e => setShowDone(e.target.checked)} />
          {' '}show done/cancelled
        </label>
        <button onClick={scaffold} disabled={scaffolding || !project}>
          {scaffolding ? 'Scaffolding…' : '⚑ Scaffold pipeline'}
        </button>
        <button className="primary" onClick={() => setOpen('new')}>+ New Task</button>
      </div>

      <div className="kanban">
        {COLUMNS.map(col => {
          const list = tasks.filter(t => t.status === col.status && visible(t));
          return (
            <div className="kanban-col" key={col.status}>
              <div className="col-head">
                <span className={`badge ${col.status}`}>{col.label}</span>
                <span className="dim">{list.length}</span>
              </div>
              <div className="col-body">
                {list.map(t => (
                  <div className="task-card" key={t.id} onClick={() => setOpen(t)}>
                    <div className="t-title">{t.title}</div>
                    <div className="t-meta">
                      <span className={`badge ${t.priority}`}>{t.priority}</span>
                      <span className="t-assignee">@{agentName(t.assignedAgent)}</span>
                      {t.dependencies.length > 0 && (
                        <span className="badge blocked">⛓ {t.dependencies.length}</span>
                      )}
                      {t.artifacts.length > 0 && (
                        <span className="badge">◈ {t.artifacts.length}</span>
                      )}
                    </div>
                  </div>
                ))}
                {list.length === 0 && <div className="empty" style={{ padding: 10 }}>—</div>}
              </div>
            </div>
          );
        })}
      </div>

      {open !== null && (
        <TaskModal task={open === 'new' ? null : open} onClose={() => setOpen(null)} />
      )}
    </div>
  );
}
