import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useApp } from '../store/useApp';
import { api, pollRun } from '../api/client';
import type { NextActionKind, ProviderInfo, TaskStatus } from '@shos/shared';
import { deriveNextAction } from '@shos/shared';
import { creditsLabel, engineLabel, friendlyError, taskStatusLabel } from '../labels';
import { runNextWithConfirm } from '../run-helpers';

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

// UI copy per next-action kind — the decision order itself lives in
// packages/shared/src/next-action.ts (shared with the server's run-next).
const ACTION_COPY: Record<NextActionKind, {
  title: string; description: string; button: string;
  mode: 'call' | 'link'; to?: string;
}> = {
  review_decisions: {
    title: 'A decision is waiting for you',
    description: 'item(s) need your review before the team can continue.',
    button: 'Review decisions', mode: 'link', to: '/approvals',
  },
  inspect_failures: {
    title: 'A task needs attention',
    description: 'task(s) failed. Open the task board to inspect the error or ask the Debugger to investigate.',
    button: 'Open failed tasks', mode: 'link', to: '/tasks',
  },
  start_workflow: {
    title: 'Start with a guided workflow',
    description: 'The AI team will prepare a problem brief, compare solution ideas, design the system, plan the MVP and challenge the proposal. You approve each stage.',
    button: 'Start Dreamer workflow', mode: 'call',
  },
  run_next: {
    title: 'The team is ready for its next task',
    description: 'Run one eligible agent task. When it finishes, review its deliverable in My Decisions before the next stage starts.',
    button: 'Run next task', mode: 'call',
  },
  work_in_progress: {
    title: 'Work is in progress',
    description: 'Check the task board to see the active task, its owner and the latest execution result.',
    button: 'View task board', mode: 'link', to: '/tasks',
  },
  check_readiness: {
    title: 'The planned work is complete',
    description: 'Generate a submission readiness report to find missing deliverables, open decisions and unverified demo claims.',
    button: 'Check submission readiness', mode: 'call',
  },
  up_to_date: {
    title: 'You are up to date',
    description: 'Review your project files, evidence and recent activity, or add a new task when the scope changes.',
    button: 'Open task board', mode: 'link', to: '/tasks',
  },
};

export default function Dashboard() {
  const {
    projects, currentProjectId, tasks, agents, events, approvals, artifacts,
    executions, refreshProject, setError,
  } = useApp();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [provider, setProvider] = useState<ProviderInfo | null>(null);
  // Devin-agent-runtime: repo registry + project backend live here so the
  // Founder can wire real execution without touching env vars.
  const [repos, setRepos] = useState<import('@shos/shared').ProjectRepository[]>([]);
  const [execCfg, setExecCfg] = useState<Awaited<ReturnType<typeof api.execConfig>> | null>(null);
  const [agentUsage, setAgentUsage] = useState<import('@shos/shared').AgentUsageSummary[]>([]);
  const [usageRecords, setUsageRecords] = useState<import('@shos/shared').UsageRecord[]>([]);
  const [repoForm, setRepoForm] = useState({ name: '', kind: 'git_remote' as 'local_path' | 'git_remote', locator: '' });
  const [setupErr, setSetupErr] = useState('');
  // App preview — the project's own running app, iframed below.
  const [appStatus, setAppStatus] = useState<import('@shos/shared').ProjectAppStatus | null>(null);
  const [appBusy, setAppBusy] = useState(false);
  const [appErr, setAppErr] = useState('');
  const [previewOpen, setPreviewOpen] = useState(false);
  const [appUrlDraft, setAppUrlDraft] = useState('');

  const loadSetup = () => {
    if (!currentProjectId) return;
    api.listRepositories(currentProjectId).then(setRepos).catch(() => {});
    api.execConfig().then(setExecCfg).catch(() => {});
    api.agentUsage(currentProjectId).then(setAgentUsage).catch(() => {});
    api.projectUsage(currentProjectId).then(u => setUsageRecords(u.records)).catch(() => {});
    api.projectApp(currentProjectId).then(setAppStatus).catch(() => setAppStatus(null));
  };

  useEffect(() => {
    api.providerInfo().then(setProvider).catch(() => {});
    loadSetup();
  }, [currentProjectId]);
  const project = projects.find(p => p.id === currentProjectId);

  // Keep the app-URL field in sync with the project (e.g. after the
  // server spawns a dev server and persists the port it picked).
  useEffect(() => {
    setAppUrlDraft(project?.appUrl ?? '');
    setPreviewOpen(false);
  }, [currentProjectId, project?.appUrl]);

  const runApp = async () => {
    if (!project) return;
    setAppBusy(true); setAppErr('');
    try {
      const st = await api.startProjectApp(project.id);
      setAppStatus(st);
      if (st.running) setPreviewOpen(true);
      refreshProject();
    } catch (err) { setAppErr(friendlyError(err)); }
    finally { setAppBusy(false); }
  };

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

  const nextAction = useMemo(
    () => deriveNextAction({
      tasks, approvals, artifacts,
      // Same rule the server applies in run-next: paused agents can't run.
      isAgentUnavailable: id => agents.some(a => a.id === id && a.status === 'paused'),
    }),
    [tasks, approvals, artifacts, agents],
  );
  const copy = ACTION_COPY[nextAction.kind];
  const description =
    nextAction.kind === 'review_decisions'
      ? `${nextAction.pendingApprovals} ${copy.description}`
      : nextAction.kind === 'inspect_failures'
        ? `${nextAction.failedTasks} ${copy.description}`
        : copy.description;

  const workflow = DREAMER_STAGES.map(stage => {
    const task = tasks.find(t => t.description.includes(`[dreamer:${stage.key}]`));
    return { ...stage, status: task?.status ?? 'not_started' };
  });
  const hasDreamerWorkflow = workflow.some(stage => stage.status !== 'not_started');

  const runPrimaryAction = async () => {
    if (!project || copy.mode !== 'call') return;
    setBusy(true);
    setMessage('');
    try {
      if (nextAction.kind === 'start_workflow') {
        const result = await api.dreamerKickoff(project.id);
        setMessage(result.created ? 'Guided workflow created. Review the five stages on the task board.' : 'The guided workflow already exists.');
      } else if (nextAction.kind === 'run_next') {
        const accepted = await runNextWithConfirm(project);
        if (!accepted) return; // founder declined the billed-work confirm
        setMessage(`Task started — ${accepted.agentId ?? 'the agent'} is working…`);
        const finished = await pollRun(accepted.id);
        setMessage(`Task finished with status: ${finished.status}. Review its deliverable before continuing.`);
      } else if (nextAction.kind === 'check_readiness') {
        const result = await api.generateReadinessReport(project.id);
        setMessage(`Readiness check: ${result.verdict.replace('_', ' ')}. Open Files to read the report and checklist.`);
      }
      await refreshProject();
    } catch (error) {
      setError(friendlyError(error));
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

      {hasDreamerWorkflow && (
        <div className="stage-strip" aria-label="Guided workflow progress">
          {workflow.map((s, i) => {
            const cls = s.status === 'completed' ? 'done'
              : s.status === 'failed' || s.status === 'blocked' ? 'blocked'
              : s.status !== 'not_started' && s.status !== 'cancelled' && s.status !== 'pending' ? 'active' : '';
            return (
              <div key={s.key} className={`stage-seg ${cls}`} title={`${s.label} — ${s.agent}`}>
                <span className="seg-num">{s.status === 'completed' ? '✓' : i + 1}</span>
                <span className="seg-label">{s.label}</span>
              </div>
            );
          })}
        </div>
      )}

      {provider?.demo && (
        <div className="demo-notice" role="status">
          <b>Demo Mode is on.</b> The AI team currently generates clearly labelled sample output, not real AI analysis. Configure a real LLM before relying on its research or proposal. <Link to="/agents">View AI Team setup →</Link>
        </div>
      )}

      <section className={`next-action-card ${copy.mode === 'link' ? 'attention' : ''}`}>
        <div className="next-action-copy">
          <div className="eyebrow">YOUR NEXT STEP</div>
          <h2>{copy.title}</h2>
          <p>{description}</p>
        </div>
        {copy.mode === 'link' && copy.to ? (
          <Link className="button-link primary" to={copy.to}>{copy.button}</Link>
        ) : (
          <button className="primary action-button" onClick={runPrimaryAction} disabled={busy}>
            {busy ? 'Working…' : copy.button}
          </button>
        )}
      </section>
      {message && <div className="success-note" role="status">{message}</div>}

      {(() => {
        // "Today" digest — real counts only, no projections.
        const today = new Date().toISOString().slice(0, 10);
        const doneToday = tasks.filter(t =>
          t.status === 'completed' && t.updatedAt?.startsWith(today)).length;
        const creditsToday = usageRecords
          .filter(r => r.kind === 'devin_acu' && r.metricSource === 'actual' && r.createdAt.startsWith(today))
          .reduce((n, r) => n + (r.units ?? 0), 0);
        const runningWorkers = executions.filter(s =>
          ['dispatched', 'running'].includes(s.status)).length;
        const lowAgents = agentUsage.filter(a =>
          a.allocatedAcu != null && a.remainingAcu != null && a.remainingAcu <= a.allocatedAcu * 0.2);
        if (!doneToday && !creditsToday && !runningWorkers && !stats.pendingApprovals && !lowAgents.length) return null;
        return (
          <div className="card" style={{ marginBottom: 14 }}>
            <div className="eyebrow">TODAY</div>
            <div className="row-line" style={{ flexWrap: 'wrap', gap: 14 }}>
              {doneToday > 0 && <span><b>{doneToday}</b> task(s) done</span>}
              {creditsToday > 0 && <span><b>{creditsToday}</b> {creditsLabel()} used</span>}
              {runningWorkers > 0 && <span><b>{runningWorkers}</b> AI worker(s) running</span>}
              {stats.pendingApprovals > 0 && (
                <span><b>{stats.pendingApprovals}</b> decision(s) waiting <Link to="/approvals">→</Link></span>
              )}
              {lowAgents.map(a => (
                <span key={a.agentId} className="dim warn">
                  {a.agentName} is low on credits ({a.remainingAcu} left) <Link to="/usage">→</Link>
                </span>
              ))}
            </div>
          </div>
        );
      })()}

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
                  <span className={`badge ${stage.status === 'not_started' ? 'pending' : stage.status}`}>{stage.status === 'not_started' ? 'not started' : taskStatusLabel(stage.status as TaskStatus)}</span>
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

      <div className="card mt">
        <div className="section-heading">
          <div><div className="eyebrow">EXECUTION SETUP</div><h2>Backend &amp; repositories</h2></div>
          <span className={`badge ${execCfg?.devinConfigured ? 'completed' : 'pending'}`}>
            {execCfg ? (execCfg.devinConfigured ? 'Devin connected' : 'Devin not connected') : '…'}
          </span>
        </div>
        {(() => {
          // Four-step founder checklist — each step mirrors a real gate in
          // delegate(): no creds → EXEC_BACKEND_UNAVAILABLE, no repo →
          // REPO_REQUIRED, no budget → uncapped spend (allowed, but the
          // Founder should choose that).
          const steps = [
            {
              done: !!execCfg?.devinConfigured,
              label: 'Connect Devin',
              hint: 'set SHOS_EXEC_DEVIN_API_KEY + ORG_ID on the server',
            },
            {
              done: repos.length > 0,
              label: 'Register a repository',
              hint: 'GitHub "owner/repo" below — agents work on this code',
            },
            {
              done: agentUsage.some(a => a.allocatedAcu != null),
              label: 'Give agents a credit budget',
              hint: `Usage page → ${creditsLabel()} per agent`,
            },
            {
              done: executions.length > 0 || tasks.some(t => !['pending', 'cancelled'].includes(t.status)),
              label: 'Run your first task',
              hint: 'task board → open a task → Run',
            },
          ];
          const doneCount = steps.filter(s => s.done).length;
          if (doneCount === steps.length) return null;
          return (
            <div style={{ margin: '4px 0 10px' }}>
              <div className="dim" style={{ fontSize: 12, marginBottom: 4 }}>
                Setup — {doneCount}/{steps.length} done
              </div>
              {steps.map((s, i) => (
                <div key={i} className={`setup-step inline ${s.done ? 'done' : 'todo'}`}>
                  <span className="tick">{s.done ? '✓' : '○'}</span>
                  <span>{s.label}{!s.done && s.hint && <span className="hint"> — {s.hint}</span>}</span>
                </div>
              ))}
            </div>
          );
        })()}
        <div className="toolbar">
          <label className="dim">project backend</label>
          <select value={project.execBackend || ''} onChange={async e => {
            try {
              await api.updateProject(project.id, { execBackend: e.target.value });
              await refreshProject(); setSetupErr('');
            } catch (err) { setSetupErr(friendlyError(err)); }
          }}>
            <option value="">server default ({execCfg?.backend ? engineLabel(execCfg.backend) : '…'})</option>
            {(execCfg?.backends ?? []).map(b => (
              <option key={b.name} value={b.name}>{engineLabel(b.name)}</option>
            ))}
          </select>
        </div>
        {setupErr && <div className="error-banner">{setupErr}</div>}
        {repos.map(r => (
          <div className="row-line" key={r.id}>
            <span className="badge">{r.kind === 'git_remote' ? 'GitHub repo' : 'Local folder'}</span>
            <span className="mono grow">{r.name} → {r.locator}</span>
            {r.isDefault && <span className="badge completed">default</span>}
          </div>
        ))}
        {repos.length === 0 && (
          <div className="dim">No repositories registered — Devin needs a
            <b> GitHub repo</b> (owner/repo) to work on.</div>
        )}
        <div className="toolbar" style={{ marginTop: 6 }}>
          <input placeholder="name" value={repoForm.name} style={{ width: 100 }}
            onChange={e => setRepoForm({ ...repoForm, name: e.target.value })} />
          <select value={repoForm.kind}
            onChange={e => setRepoForm({ ...repoForm, kind: e.target.value as 'local_path' | 'git_remote' })}>
            <option value="git_remote">GitHub repo</option>
            <option value="local_path">Local folder</option>
          </select>
          <input placeholder={repoForm.kind === 'git_remote' ? 'owner/repo' : '/abs/path'}
            value={repoForm.locator} style={{ flex: 1 }}
            onChange={e => setRepoForm({ ...repoForm, locator: e.target.value })} />
          <button className="ghost" disabled={!repoForm.name.trim() || !repoForm.locator.trim()}
            onClick={async () => {
              try {
                await api.registerRepository(project.id, {
                  name: repoForm.name.trim(), kind: repoForm.kind, locator: repoForm.locator.trim(),
                });
                setRepoForm({ name: '', kind: 'git_remote', locator: '' });
                setSetupErr(''); loadSetup();
              } catch (err) { setSetupErr(friendlyError(err)); }
            }}>register</button>
        </div>
      </div>

      <div className="card mt">
        <div className="section-heading">
          <div><div className="eyebrow">APP PREVIEW</div><h2>Run the app</h2></div>
          <span className={`badge ${appStatus?.running ? 'completed' : 'pending'}`}>
            {appStatus == null ? '…' : appStatus.running ? 'running' : appStatus.hasApp ? 'ready' : 'no app yet'}
          </span>
        </div>
        <div className="dim" style={{ marginBottom: 8 }}>
          Opens the project's own app right here — the dev server starts from the project workspace.
          {appStatus && !appStatus.hasApp && ' Nothing to run yet: the workspace needs an app/ folder with a package.json, or set the URL of an app already running below.'}
        </div>
        <div className="toolbar">
          <label className="dim">app url</label>
          <input value={appUrlDraft} placeholder="http://127.0.0.1:5174" style={{ flex: 1 }}
            onChange={e => setAppUrlDraft(e.target.value)} />
          {appUrlDraft !== (project?.appUrl ?? '') && (
            <button className="ghost" disabled={appBusy} onClick={async () => {
              try {
                await api.updateProject(project!.id, { appUrl: appUrlDraft.trim() });
                await refreshProject(); setAppErr(''); loadSetup();
              } catch (err) { setAppErr(friendlyError(err)); }
            }}>save</button>
          )}
          <button className="primary" disabled={appBusy || !project}
            onClick={appStatus?.running ? () => setPreviewOpen(o => !o) : runApp}>
            {appBusy ? 'Starting…' : appStatus?.running ? (previewOpen ? 'Hide preview' : 'Show preview') : 'Run app'}
          </button>
          {appStatus?.managed && (
            <button className="ghost" disabled={appBusy} onClick={async () => {
              setAppBusy(true); setAppErr('');
              try { setAppStatus(await api.stopProjectApp(project!.id)); setPreviewOpen(false); }
              catch (err) { setAppErr(friendlyError(err)); }
              finally { setAppBusy(false); }
            }}>Stop</button>
          )}
          {appStatus?.url && <a href={appStatus.url} target="_blank" rel="noreferrer">open in new tab ↗</a>}
        </div>
        {appErr && <div className="error-banner">{appErr}</div>}
        {previewOpen && appStatus?.running && appStatus.url && (
          <iframe className="app-preview" src={appStatus.url} title={`${project.name} app`} />
        )}
      </div>

      <div className="grid cols-2 mt overview-secondary-grid">
        <div className="card">
          <div className="section-heading"><div><div className="eyebrow">WORK STATUS</div><h2>Task overview</h2></div><Link to="/tasks">Open board →</Link></div>
          {STATUS_ORDER.map(status => {
            const list = tasks.filter(task => task.status === status);
            if (!list.length) return null;
            return <div className="list-row" key={status}><span className={`badge ${status}`}>{taskStatusLabel(status)}</span><span className="grow dim">{list.length} task(s)</span><span className="mono dim">{list.slice(0, 2).map(t => t.title).join(' · ')}{list.length > 2 ? ' …' : ''}</span></div>;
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
