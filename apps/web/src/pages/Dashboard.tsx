import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../store/useApp';
import { api } from '../api/client';
import type { ProviderInfo, TaskStatus } from '@shos/shared';

const STATUS_ORDER: TaskStatus[] = [
  'in_progress', 'review', 'needs_approval', 'blocked', 'failed', 'pending', 'completed', 'cancelled',
];

const DREAMER_STAGES = [
  { key: 'problem-brief', label: 'Understand the problem', agent: 'Product Strategist' },
  { key: 'solution-concept', label: 'Choose a solution', agent: 'Innovation Researcher' },
  { key: 'architecture', label: 'Design the system', agent: 'Solution Architect' },
  { key: 'mvp-plan', label: 'Plan the MVP', agent: 'MVP Builder' },
  { key: 'jury-review', label: 'Challenge the proposal', agent: 'Jury Reviewer' },
];

type PrimaryAction =
  | { kind: 'start'; title: string; description: string; button: string }
  | { kind: 'run'; title: string; description: string; button: string }
  | { kind: 'readiness'; title: string; description: string; button: string }
  | { kind: 'link'; title: string; description: string; button: string; to: string }
  | { kind: 'idle'; title: string; description: string; button: string; to: string };

export default function Dashboard() {
  const {
    projects, currentProjectId, tasks, agents, events, approvals, artifacts,
    refreshProject, setError,
  } = useApp();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [provider, setProvider] = useState<ProviderInfo | null>(null);

  useEffect(() => {
    api.providerInfo().then(setProvider).catch(() => {});
  }, []);
  const project = projects.find(p => p.id === currentProjectId);

  const stats = useMemo(() => {
    const by = (s: TaskStatus) => tasks.filter(t => t.status === s).length;
    const done = by('completed');
    const active = tasks.filter(t => !['completed', 'cancelled'].includes(t.status)).length;
    return {
      total: tasks.length,
      done,
      active,
      pct: tasks.length ? Math.round((done / tasks.length) * 100) : 0,
      pendingApprovals: approvals.filter(a => a.status === 'pending').length,
      workingAgents: agents.filter(a => a.status === 'working').length,
      failed: by('failed'),
    };
  }, [tasks, approvals, agents]);

  const primaryAction = useMemo<PrimaryAction>(() => {
    if (stats.pendingApprovals > 0) {
      return {
        kind: 'link', title: 'A decision is waiting for you',
        description: `${stats.pendingApprovals} item(s) need your review before the team can continue.`,
        button: 'Review decisions', to: '/approvals',
      };
    }
    if (stats.failed > 0) {
      return {
        kind: 'link', title: 'A task needs attention',
        description: `${stats.failed} task(s) failed. Open the task board to inspect the error or ask the Debugger to investigate.`,
        button: 'Open failed tasks', to: '/tasks',
      };
    }
    if (tasks.length === 0) {
      return {
        kind: 'start', title: 'Start with a guided workflow',
        description: 'The AI team will prepare a problem brief, compare solution ideas, design the system, plan the MVP and challenge the proposal. You approve each stage.',
        button: 'Start Dreamer workflow',
      };
    }
    const byId = new Map(tasks.map(task => [task.id, task]));
    const ready = tasks.some(task =>
      task.status === 'pending' && task.assignedAgent !== 'human' && task.assignedAgent !== 'system' &&
      task.dependencies.every(id => byId.get(id)?.status === 'completed'));
    if (ready) {
      return {
        kind: 'run', title: 'The team is ready for its next task',
        description: 'Run one eligible agent task. When it finishes, review its deliverable in My Decisions before the next stage starts.',
        button: 'Run next task',
      };
    }
    if (tasks.some(task => task.status === 'in_progress')) {
      return {
        kind: 'idle', title: 'Work is in progress',
        description: 'Check the task board to see the active task, its owner and the latest execution result.',
        button: 'View task board', to: '/tasks',
      };
    }
    const readinessExists = artifacts.some(a => a.path === 'submission/readiness-report.md');
    if (tasks.length > 0 && tasks.every(task => ['completed', 'cancelled'].includes(task.status)) && !readinessExists) {
      return {
        kind: 'readiness', title: 'The planned work is complete',
        description: 'Generate a submission readiness report to find missing deliverables, open decisions and unverified demo claims.',
        button: 'Check submission readiness',
      };
    }
    return {
      kind: 'idle', title: 'You are up to date',
      description: 'Review your project files, evidence and recent activity, or add a new task when the scope changes.',
      button: 'Open task board', to: '/tasks',
    };
  }, [tasks, stats, artifacts]);

  const workflow = DREAMER_STAGES.map(stage => {
    const task = tasks.find(t => t.description.includes(`[dreamer:${stage.key}]`));
    return { ...stage, status: task?.status ?? 'not_started' };
  });
  const hasDreamerWorkflow = workflow.some(stage => stage.status !== 'not_started');

  const runPrimaryAction = async () => {
    if (!project || !['start', 'run', 'readiness'].includes(primaryAction.kind)) return;
    setBusy(true);
    setMessage('');
    try {
      if (primaryAction.kind === 'start') {
        const result = await api.dreamerKickoff(project.id);
        setMessage(result.created ? 'Guided workflow created. Review the five stages on the task board.' : 'The guided workflow already exists.');
      } else if (primaryAction.kind === 'run') {
        const result = await api.runNextTask(project.id);
        setMessage(`Task finished with status: ${result.status}. Review its deliverable before continuing.`);
      } else if (primaryAction.kind === 'readiness') {
        const result = await api.generateReadinessReport(project.id);
        setMessage(`Readiness check: ${result.verdict.replace('_', ' ')}. Open Files to read the report and checklist.`);
      }
      await refreshProject();
    } catch (error) {
      setError((error as Error).message);
    } finally {
      setBusy(false);
    }
  };

  if (!project) return null;

  return (
    <div className="overview-page">
      <div className="overview-heading">
        <div>
          <div className="eyebrow">PROJECT OVERVIEW</div>
          <h1 className="page-title">{project.name}</h1>
          <p className="page-sub">{project.goal || project.description || 'Add a clear project goal so the AI team knows what success looks like.'}</p>
        </div>
        <Link className="subtle-link" to="/tasks">View all work →</Link>
      </div>

      {provider?.demo && (
        <div className="demo-notice" role="status">
          <b>Demo Mode is on.</b> The AI team currently generates clearly labelled sample output, not real AI analysis. Configure a real LLM before relying on its research or proposal. <Link to="/agents">View AI Team setup →</Link>
        </div>
      )}

      <section className={`next-action-card ${primaryAction.kind === 'link' ? 'attention' : ''}`}>
        <div className="next-action-copy">
          <div className="eyebrow">YOUR NEXT STEP</div>
          <h2>{primaryAction.title}</h2>
          <p>{primaryAction.description}</p>
        </div>
        {primaryAction.kind === 'link' || primaryAction.kind === 'idle' ? (
          <Link className="button-link primary" to={primaryAction.to}>{primaryAction.button}</Link>
        ) : (
          <button className="primary action-button" onClick={runPrimaryAction} disabled={busy}>
            {busy ? 'Working…' : primaryAction.button}
          </button>
        )}
      </section>
      {message && <div className="success-note" role="status">{message}</div>}

      <div className="grid cols-4 overview-stats">
        <div className="card"><div className="stat">{stats.active}</div><div className="stat-label">Open tasks</div></div>
        <div className="card"><div className="stat">{stats.done}<span className="dim" style={{ fontSize: 14 }}>/{stats.total}</span></div><div className="stat-label">Completed · {stats.pct}%</div></div>
        <div className="card"><div className="stat">{stats.workingAgents}<span className="dim" style={{ fontSize: 14 }}>/{agents.length}</span></div><div className="stat-label">AI agents working</div></div>
        <div className="card"><div className="stat">{stats.pendingApprovals}</div><div className="stat-label">Decisions waiting</div></div>
      </div>

      <div className="grid cols-2 mt overview-main-grid">
        <div className="card">
          <div className="section-heading">
            <div><div className="eyebrow">PROJECT FLOW</div><h2>Five steps to your proposal</h2></div>
            {hasDreamerWorkflow && <span className="muted-count">{workflow.filter(s => s.status === 'completed').length}/5 done</span>}
          </div>
          {!hasDreamerWorkflow ? (
            <div className="guided-empty">
              <p>Your AI team follows a guided sequence. Start it once, then approve each deliverable before the next stage runs.</p>
              <ol>
                <li>Understand the problem</li>
                <li>Choose a differentiated solution</li>
                <li>Design the smallest credible system</li>
                <li>Plan the MVP build</li>
                <li>Review it like a competition juror</li>
              </ol>
              <Link to="/agents">Meet your AI team →</Link>
            </div>
          ) : (
            <div className="stage-list">
              {workflow.map((stage, index) => (
                <div className="stage-row" key={stage.key}>
                  <span className={`stage-number ${stage.status === 'completed' ? 'done' : stage.status === 'in_progress' || stage.status === 'review' ? 'active' : ''}`}>{stage.status === 'completed' ? '✓' : index + 1}</span>
                  <div className="stage-copy"><b>{stage.label}</b><span>{stage.agent}</span></div>
                  <span className={`badge ${stage.status === 'not_started' ? 'pending' : stage.status}`}>{stage.status.replace('_', ' ')}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="card">
          <div className="section-heading">
            <div><div className="eyebrow">NEEDS YOUR ATTENTION</div><h2>My decisions</h2></div>
            <Link to="/approvals">View all →</Link>
          </div>
          {approvals.filter(a => a.status === 'pending').slice(0, 4).map(a => (
            <div className="list-row" key={a.id}>
              <span className="badge needs_approval">{a.type.replace('_', ' ')}</span>
              <span className="grow">{a.title}</span>
              <Link to="/approvals">Review</Link>
            </div>
          ))}
          {stats.pendingApprovals === 0 && <div className="guided-empty">Nothing is waiting for approval. The team will pause here whenever it needs your decision.</div>}
          {stats.failed > 0 && (
            <div className="attention-note"><b>{stats.failed} failed task(s)</b><span>Inspect the error and escalate to the Debugger from the task details.</span><Link to="/tasks">Open tasks →</Link></div>
          )}
        </div>
      </div>

      <div className="grid cols-2 mt overview-secondary-grid">
        <div className="card">
          <div className="section-heading"><div><div className="eyebrow">WORK STATUS</div><h2>Task overview</h2></div><Link to="/tasks">Open board →</Link></div>
          {STATUS_ORDER.map(status => {
            const list = tasks.filter(task => task.status === status);
            if (!list.length) return null;
            return <div className="list-row" key={status}><span className={`badge ${status}`}>{status.replace('_', ' ')}</span><span className="grow dim">{list.length} task(s)</span><span className="mono dim">{list.slice(0, 2).map(t => t.title).join(' · ')}{list.length > 2 ? ' …' : ''}</span></div>;
          })}
          {tasks.length === 0 && <div className="guided-empty">No tasks yet. Use the button above to create your guided workflow.</div>}
        </div>
        <div className="card">
          <div className="section-heading"><div><div className="eyebrow">LATEST OUTPUT</div><h2>Project files</h2></div><Link to="/workspace">Browse files →</Link></div>
          {artifacts.slice(0, 5).map(a => (
            <div className="list-row" key={a.id}>
              <span className="badge">{a.type}</span><span className="grow mono">{a.path}</span><span className={`badge ${a.status}`}>{a.status}</span>
            </div>
          ))}
          {artifacts.length === 0 && <div className="guided-empty">Deliverables created by the AI team will appear here.</div>}
        </div>
      </div>

      <div className="card mt">
        <div className="section-heading"><div><div className="eyebrow">TEAM ACTIVITY</div><h2>What changed recently</h2></div><Link to="/activity">View timeline →</Link></div>
        <div className="timeline">
          {events.slice(0, 5).map(ev => <div className="tl-item" key={ev.id}>{ev.message}<div className="tl-meta">{ev.actor} · {ev.type} · {new Date(ev.createdAt).toLocaleString()}</div></div>)}
        </div>
        {events.length === 0 && <div className="guided-empty">Project actions and agent runs will be recorded here.</div>}
      </div>
    </div>
  );
}
