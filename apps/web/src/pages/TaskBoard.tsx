import { useEffect, useState } from 'react';
import { useApp } from '../store/useApp';
import { api } from '../api/client';
import TaskModal from '../components/TaskModal';
import type { AgentTask, ProviderInfo, TaskStatus } from '@shos/shared';

const COLUMNS: { status: TaskStatus; label: string }[] = [
  { status: 'pending', label: 'Pending' },
  { status: 'in_progress', label: 'In Progress' },
  { status: 'review', label: 'Review' },
  { status: 'blocked', label: 'Blocked' },
  { status: 'failed', label: 'Failed' },
  { status: 'completed', label: 'Completed' },
];

export default function TaskBoard() {
  const { tasks, agents, projects, currentProjectId, refreshProject, setError } = useApp();
  const [open, setOpen] = useState<AgentTask | null | 'new'>(null);
  const [showDone, setShowDone] = useState(false);
  const [scaffolding, setScaffolding] = useState(false);
  const [kickingOff, setKickingOff] = useState(false);
  const [kickoffNote, setKickoffNote] = useState<string | null>(null);
  const [provider, setProvider] = useState<ProviderInfo | null>(null);
  const project = projects.find(p => p.id === currentProjectId) ?? null;

  useEffect(() => {
    api.providerInfo().then(setProvider).catch(() => {});
  }, []);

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

  const kickoff = async () => {
    if (!project) return;
    setKickingOff(true);
    try {
      const res = await api.dreamerKickoff(project.id);
      setKickoffNote(res.created
        ? `Dreamer workflow created — ${res.tasks.length} stages queued.`
        : 'Dreamer workflow already exists — existing tasks shown.');
      await refreshProject();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setKickingOff(false);
    }
  };

  const proposePlan = async () => {
    if (!project) return;
    setKickingOff(true);
    setKickoffNote(null);
    try {
      const res = await api.decomposeGoal(project.id);
      setKickoffNote(
        `Orchestrator proposed ${res.plan.tasks.length} task(s) — approve or reject in the Approval Center.`,
      );
      await refreshProject();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setKickingOff(false);
    }
  };

  const runNext = async () => {
    if (!project) return;
    setKickingOff(true);
    setKickoffNote(null);
    try {
      const run = await api.runNextTask(project.id);
      setKickoffNote(`Ran next ready task — run ${run.status}, ${run.artifactsWritten} artifact(s).`);
      await refreshProject();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setKickingOff(false);
    }
  };

  const progressReport = async () => {
    if (!project) return;
    setKickingOff(true);
    setKickoffNote(null);
    try {
      const res = await api.generateProgressReport(project.id);
      setKickoffNote(`Progress report written to ${res.artifact.path} (v${res.artifact.version}).`);
      await refreshProject();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setKickingOff(false);
    }
  };

  const readiness = async () => {
    if (!project) return;
    setKickingOff(true);
    setKickoffNote(null);
    try {
      const res = await api.generateReadinessReport(project.id);
      setKickoffNote(
        `Readiness: ${res.verdict.replace('_', ' ')} — ${res.report.path} (v${res.report.version}) + ${res.checklist.path}.`,
      );
      await refreshProject();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setKickingOff(false);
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
        {provider?.demo && (
          <span className="badge demo">DEMO MODE — outputs are synthetic</span>
        )}
        <button onClick={scaffold} disabled={scaffolding || !project}>
          {scaffolding ? 'Scaffolding…' : '⚑ Scaffold pipeline'}
        </button>
        <button className="primary" onClick={kickoff} disabled={kickingOff || !project}>
          {kickingOff ? 'Starting…' : '✦ Start Dreamer workflow'}
        </button>
        <button onClick={proposePlan} disabled={kickingOff || !project}>
          ◈ Propose plan
        </button>
        <button onClick={runNext} disabled={kickingOff || !project}>
          ▶ Run next
        </button>
        <button onClick={progressReport} disabled={kickingOff || !project}>
          ⟳ Progress report
        </button>
        <button onClick={readiness} disabled={kickingOff || !project}>
          ✓ Readiness
        </button>
        <button className="primary" onClick={() => setOpen('new')}>+ New Task</button>
      </div>

      {kickoffNote && (
        <div className="dim" style={{ marginBottom: 10, fontSize: 12 }}
          onClick={() => setKickoffNote(null)}>
          {kickoffNote} — click to dismiss
        </div>
      )}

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
