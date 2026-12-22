import { useEffect, useState } from 'react';
import { useApp } from '../store/useApp';
import { api, pollRun } from '../api/client';
import { runNextWithConfirm } from '../run-helpers';
import TaskModal from '../components/TaskModal';
import type { AgentTask, ProviderInfo, TaskStatus } from '@shos/shared';

const COLUMNS: { status: TaskStatus; label: string }[] = [
  { status: 'pending', label: 'To do' },
  { status: 'in_progress', label: 'In progress' },
  { status: 'review', label: 'Review' },
  { status: 'blocked', label: 'Blocked' },
  { status: 'failed', label: 'Needs attention' },
  { status: 'completed', label: 'Done' },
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
  const hasDreamerWorkflow = tasks.some(task => task.description.includes('[dreamer:'));

  useEffect(() => {
    api.providerInfo().then(setProvider).catch(() => {});
  }, []);

  const scaffold = async () => {
    if (!project) return;
    setScaffolding(true);
    try {
      await api.scaffoldPipeline(project.id);
      await refreshProject();
      setKickoffNote('Basic pipeline created. Open a task to inspect its instructions.');
    } catch (e) { setError((e as Error).message); }
    finally { setScaffolding(false); }
  };

  const kickoff = async () => {
    if (!project) return;
    setKickingOff(true);
    setKickoffNote(null);
    try {
      const res = await api.dreamerKickoff(project.id);
      setKickoffNote(res.created
        ? 'Guided workflow created. Run the first task, then review its deliverable in My Decisions.'
        : 'The guided workflow already exists. Continue from the current task.');
      await refreshProject();
    } catch (e) { setError((e as Error).message); }
    finally { setKickingOff(false); }
  };

  const proposePlan = async () => {
    if (!project) return;
    setKickingOff(true); setKickoffNote(null);
    try {
      const res = await api.decomposeGoal(project.id);
      setKickoffNote(`The Orchestrator suggested ${res.plan.tasks.length} task(s). Review and approve the plan in My Decisions before tasks are created.`);
      await refreshProject();
    } catch (e) { setError((e as Error).message); }
    finally { setKickingOff(false); }
  };

  const runNext = async () => {
    if (!project) return;
    setKickingOff(true); setKickoffNote(null);
    try {
      const run = await runNextWithConfirm(project);
      if (!run) { setKickingOff(false); return; } // founder declined
      setKickoffNote(`Run ${run.id} started (${run.engine}) — it finishes in the background; the task lands in review when done.`);
      await pollRun(run.id);
      await refreshProject();
      setKickoffNote(`Run finished. Review the result before continuing.`);
    } catch (e) { setError((e as Error).message); }
    finally { setKickingOff(false); }
  };

  const progressReport = async () => {
    if (!project) return;
    setKickingOff(true); setKickoffNote(null);
    try {
      const res = await api.generateProgressReport(project.id);
      setKickoffNote(`Progress report saved to ${res.artifact.path}.`);
      await refreshProject();
    } catch (e) { setError((e as Error).message); }
    finally { setKickingOff(false); }
  };

  const readiness = async () => {
    if (!project) return;
    setKickingOff(true); setKickoffNote(null);
    try {
      const res = await api.generateReadinessReport(project.id);
      setKickoffNote(`Submission check: ${res.verdict.replace('_', ' ')}. Read the report and demo checklist in Files.`);
      await refreshProject();
    } catch (e) { setError((e as Error).message); }
    finally { setKickingOff(false); }
  };

  const visible = (t: AgentTask) => showDone || !['completed', 'cancelled'].includes(t.status);
  const agentName = (id: string) => id === 'human' ? 'You' : agents.find(a => a.id === id)?.name ?? id;

  return (
    <div>
      <div className="tasks-heading">
        <div>
          <div className="eyebrow">PROJECT WORK</div>
          <h1 className="page-title">Tasks</h1>
          <p className="page-sub">Run one task at a time. Check the deliverable, make your decision, then continue to the next stage.</p>
        </div>
        <div className="tasks-actions">
          {!hasDreamerWorkflow && (
            <button className="primary" onClick={kickoff} disabled={kickingOff || !project}>
              {kickingOff ? 'Starting…' : 'Start guided workflow'}
            </button>
          )}
          <button onClick={runNext} disabled={kickingOff || !project}>
            {kickingOff ? 'Working…' : 'Run next task'}
          </button>
          <button onClick={() => setOpen('new')}>+ Add task</button>
          <details className="more-actions">
            <summary>More actions</summary>
            <div className="more-actions-menu">
              <p>For custom or advanced workflows</p>
              <button onClick={proposePlan} disabled={kickingOff || !project}>Ask Orchestrator to make a plan</button>
              <button onClick={progressReport} disabled={kickingOff || !project}>Create progress report</button>
              <button onClick={readiness} disabled={kickingOff || !project}>Check submission readiness</button>
              <button onClick={scaffold} disabled={scaffolding || !project}>Create basic 3-task pipeline</button>
            </div>
          </details>
        </div>
      </div>

      <div className="tasks-helper-row">
        <span>Need a hand? <a href="#" onClick={e => { e.preventDefault(); setKickoffNote('Start guided workflow creates five linked stages. Run next task executes one eligible agent task. My Decisions is where you approve each result.'); }}>How this works</a></span>
        {provider?.demo && <span className="badge demo">Demo Mode · outputs are examples, not real AI work</span>}
        <label className="dim" style={{ fontSize: 12 }}>
          <input type="checkbox" checked={showDone} onChange={e => setShowDone(e.target.checked)} /> Show completed tasks
        </label>
      </div>

      {kickoffNote && <div className="success-note" role="status">{kickoffNote}<button onClick={() => setKickoffNote(null)} aria-label="Dismiss message">Dismiss</button></div>}

      <div className="kanban">
        {COLUMNS.map(col => {
          const list = tasks.filter(t => t.status === col.status && visible(t));
          return (
            <div className="kanban-col" key={col.status}>
              <div className="col-head"><span className={`badge ${col.status}`}>{col.label}</span><span className="dim">{list.length}</span></div>
              <div className="col-body">
                {list.map(t => (
                  <div className="task-card" key={t.id} onClick={() => setOpen(t)} role="button" tabIndex={0} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') setOpen(t); }}>
                    <div className="t-title">{t.title}</div>
                    <div className="t-meta">
                      <span className={`badge ${t.priority}`}>{t.priority}</span>
                      <span className="t-assignee">{agentName(t.assignedAgent)}</span>
                      {t.dependencies.length > 0 && <span className="badge blocked">Depends on {t.dependencies.length}</span>}
                      {t.artifacts.length > 0 && <span className="badge">{t.artifacts.length} file(s)</span>}
                    </div>
                  </div>
                ))}
                {list.length === 0 && <div className="empty" style={{ padding: 10 }}>Nothing here</div>}
              </div>
            </div>
          );
        })}
      </div>

      {open !== null && <TaskModal task={open === 'new' ? null : open} onClose={() => setOpen(null)} />}
    </div>
  );
}
