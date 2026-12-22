import { useEffect, useState } from 'react';
import { useApp } from '../store/useApp';
import { api, ApiError, pollRun } from '../api/client';
import { allowedTransitions, TASK_PRIORITIES } from '@shos/shared';
import type { AgentTask, TaskStatus, ActivityEvent, AgentRun } from '@shos/shared';
import { creditsLabel, engineLabel, friendlyError, runStatusLabel, sessionStatusLabel, taskStatusLabel } from '../labels';

// Combined create + detail modal. Detail mode shows the transition
// buttons the status machine allows, plus task event history.

export default function TaskModal({ task, onClose }: { task: AgentTask | null; onClose: () => void }) {
  const { agents, tasks, projects, createTask, updateTask, transitionTask, refreshProject } = useApp();
  const isNew = !task;

  const [title, setTitle] = useState(task?.title ?? '');
  const [description, setDescription] = useState(task?.description ?? '');
  const [assignedAgent, setAssignedAgent] = useState(task?.assignedAgent ?? 'orchestrator');
  const [priority, setPriority] = useState(task?.priority ?? 'medium');
  const [deps, setDeps] = useState<string[]>(task?.dependencies ?? []);
  const [criteria, setCriteria] = useState((task?.acceptanceCriteria ?? []).join('\n'));
  const [history, setHistory] = useState<ActivityEvent[]>([]);
  const [runs, setRuns] = useState<AgentRun[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [running, setRunning] = useState(false);
  const { executions } = useApp();
  const taskSessions = executions.filter(s => s.taskId === task?.id);
  // Devin-agent-runtime: engine selection — 'auto' resolves project→global;
  // 'llm' is the in-process loop; a backend name runs a real session.
  const [engine, setEngine] = useState('auto');
  const [execCfg, setExecCfg] = useState<Awaited<ReturnType<typeof api.execConfig>> | null>(null);

  useEffect(() => {
    if (task) {
      api.taskEvents(task.id).then(setHistory).catch(() => {});
      api.taskRuns(task.id).then(setRuns).catch(() => {});
      api.execConfig().then(setExecCfg).catch(() => {});
    }
  }, [task?.id]);

  const save = async () => {
    setBusy(true); setErr('');
    try {
      const input = {
        title, description, assignedAgent, priority,
        dependencies: deps,
        acceptanceCriteria: criteria.split('\n').map(s => s.trim()).filter(Boolean),
      };
      if (isNew) await createTask(input);
      else await updateTask(task.id, input);
      onClose();
    } catch (e) {
      setErr(friendlyError(e));
      setBusy(false);
    }
  };

  const doTransition = async (to: TaskStatus) => {
    setBusy(true); setErr('');
    try { await transitionTask(task!.id, to); onClose(); }
    catch (e) {
      setErr(e instanceof ApiError
        ? `${e.message}${Array.isArray(e.details) ? '\n' + (e.details as {title:string;status:string}[]).map(d => `• ${d.title} (${d.status})`).join('\n') : ''}`
        : String(e));
      setBusy(false);
    }
  };

  const runAgent = async () => {
    setRunning(true); setErr('');
    try {
      const chosen = engine === 'auto' ? undefined : engine;
      // Mirror the server's resolution (project execBackend → global) so
      // 'auto' also gets the Founder confirmation when it lands on a real
      // backend — otherwise every auto→devin run dies CONFIRMATION_REQUIRED.
      const resolved = chosen
        ?? (projects.find(p => p.id === task?.projectId)?.execBackend || execCfg?.backend);
      const realBackend = resolved && !['llm', 'demo', 'disabled'].includes(resolved);
      let confirmed = false;
      if (realBackend) {
        if (resolved === 'devin' && execCfg && !execCfg.devinConfigured) {
          setErr('Devin backend selected but credentials are not configured on the server.');
          setRunning(false);
          return;
        }
        confirmed = window.confirm(
          `Let ${task!.assignedAgent} do real AI work on "${task!.title}" via ${engineLabel(resolved)}?` +
          (resolved === 'devin'
            ? (execCfg?.devinMaxAcu
                ? `\nIt may use up to ${execCfg.devinMaxAcu} ${creditsLabel()}.`
                : '\nThere is no per-session credit cap configured.')
            : '\nA real coding worker will run on a registered repository.'));
        if (!confirmed) { setRunning(false); return; }
      }
      const accepted = await api.runTask(task!.id, {
        ...(chosen ? { engine: chosen } : {}),
        ...(confirmed ? { confirmed: true } : {}),
      });
      await pollRun(accepted.id);
      await refreshProject();
      setRuns(await api.taskRuns(task!.id));
      api.taskEvents(task!.id).then(setHistory).catch(() => {});
    } catch (e) {
      setErr(friendlyError(e));
      await refreshProject().catch(() => {});
    } finally {
      setRunning(false);
    }
  };

  const delegate = async () => {
    setBusy(true); setErr('');
    try {
      // Every real backend needs a visible Founder confirmation before
      // the session can start (Blueprint §3.5 + Phase 7) — the server
      // enforces it too.
      const cfg = await api.execConfig();
      let confirmed = false;
      if (!cfg.demo) {
        if (cfg.backend === 'devin' && !cfg.devinConfigured) {
          setErr('Devin backend selected but credentials are not configured on the server.');
          setBusy(false);
          return;
        }
        confirmed = window.confirm(
          `Send "${task!.title}" to a real ${engineLabel(cfg.backend)} worker?` +
          (cfg.backend === 'devin'
            ? (cfg.devinMaxAcu
                ? `\nIt may use up to ${cfg.devinMaxAcu} ${creditsLabel()}.`
                : '\nThere is no per-session credit cap configured.')
            : '\nA real coding worker will run on a registered repository.'));
        if (!confirmed) { setBusy(false); return; }
      }
      await api.delegateTask(task!.id, undefined, confirmed);
      await refreshProject();
    } catch (e) {
      setErr(friendlyError(e));
    } finally {
      setBusy(false);
    }
  };

  const escalate = async (runId: string) => {
    setBusy(true); setErr('');
    try {
      await api.escalateRun(runId);
      await refreshProject();
      onClose();
    } catch (e) {
      setErr(friendlyError(e));
      setBusy(false);
    }
  };

  const evaluate = async () => {
    setBusy(true); setErr('');
    try {
      await api.evaluateTask(task!.id);
      await refreshProject();
      onClose();
    } catch (e) {
      setErr(friendlyError(e));
      setBusy(false);
    }
  };

  const depOptions = tasks.filter(t => t.id !== task?.id && t.status !== 'cancelled');
  const canRun = !isNew && task.assignedAgent !== 'human' && task.assignedAgent !== 'system'
    && (task.status === 'pending' || task.status === 'in_progress' || task.status === 'failed');
  const canEvaluate = !isNew && (task.status === 'review' || task.status === 'completed');
  const canDelegate = !isNew && task.assignedAgent === 'builder'
    && !['completed', 'cancelled'].includes(task.status)
    && !taskSessions.some(s => ['dispatched', 'running', 'awaiting_collection'].includes(s.status));

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <h2>{isNew ? 'New Task' : <>Task <span className="badge">{task.id}</span></>}</h2>
        {err && <div className="error-banner" style={{ whiteSpace: 'pre-wrap' }}>{err}</div>}

        {!isNew && (
          <div className="toolbar" style={{ marginBottom: 12 }}>
            <span className={`badge ${task.status}`}>{taskStatusLabel(task.status)}</span>
            <span className="grow" />
            {allowedTransitions(task.status).map(to => (
              <button key={to} disabled={busy} onClick={() => doTransition(to)}
                className={to === 'review' || to === 'in_progress' ? 'primary' : ''}>
                → {taskStatusLabel(to)}
              </button>
            ))}
            {canRun && (
              <>
                <button className="primary" disabled={running || busy} onClick={runAgent}>
                  {running ? 'Working…' : `▶ Run ${agents.find(a => a.id === task.assignedAgent)?.name ?? task.assignedAgent}`}
                </button>
                <details style={{ fontSize: 12 }}>
                  <summary style={{ cursor: 'pointer', color: 'var(--text-dim)' }}>
                    Advanced — how it runs
                  </summary>
                  <div className="toolbar" style={{ marginTop: 6 }}>
                    <span className="dim">engine</span>
                    <select value={engine} onChange={e => setEngine(e.target.value)}
                      title="Auto follows the project setting; in-app reasoning for light tasks; a cloud/local worker for real execution.">
                      <option value="auto">Auto (project default)</option>
                      <option value="llm">{engineLabel('llm')}</option>
                      {(execCfg?.backends ?? [])
                        .filter(b => b.name !== 'disabled' && b.name !== 'demo')
                        .map(b => (
                          <option key={b.name} value={b.name}>{engineLabel(b.name)}</option>
                        ))}
                    </select>
                  </div>
                </details>
              </>
            )}
            {canEvaluate && (
              <button disabled={busy} onClick={evaluate}>Evaluate</button>
            )}
            {canDelegate && (
              <button disabled={busy} onClick={delegate}
                title="Hand this task to an external coding worker (Orca). Results come back for your review — the task still waits for approval.">
                ⇗ Delegate to worker
              </button>
            )}
          </div>
        )}

        <div className="field">
          <label>Title *</label>
          <input autoFocus value={title} onChange={e => setTitle(e.target.value)} />
        </div>
        <div className="field">
          <label>Description</label>
          <textarea value={description} onChange={e => setDescription(e.target.value)} />
        </div>
        <div className="form-row">
          <div className="field">
            <label>Assignee</label>
            <select value={assignedAgent} onChange={e => setAssignedAgent(e.target.value)}>
              <option value="human">human (you)</option>
              {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
          </div>
          <div className="field">
            <label>Priority</label>
            <select value={priority} onChange={e => setPriority(e.target.value as AgentTask['priority'])}>
              {TASK_PRIORITIES.map(p => <option key={p} value={p}>{p}</option>)}
            </select>
          </div>
        </div>
        <div className="field">
          <label>Dependencies (must complete before this task can start)</label>
          <select multiple size={Math.min(4, Math.max(2, depOptions.length))}
            value={deps}
            onChange={e => setDeps([...e.target.selectedOptions].map(o => o.value))}>
            {depOptions.map(t => (
              <option key={t.id} value={t.id}>
                [{t.status}] {t.title}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label>Acceptance criteria (one per line)</label>
          <textarea value={criteria} onChange={e => setCriteria(e.target.value)}
            placeholder="e.g. research-report.md exists in workspace/research/" />
        </div>

        {!isNew && runs.length > 0 && (
          <div className="field">
            <label>Agent runs</label>
            <div className="timeline" style={{ maxHeight: 200, overflowY: 'auto' }}>
              {runs.map(r => (
                <div className="tl-item" key={r.id}>
                  <span className={`badge ${r.status === 'completed' ? 'completed' : 'failed'}`}>{runStatusLabel(r.status)}</span>
                  {' '}<span className="mono dim">{r.provider}{r.demo ? ' · DEMO' : ''}</span>
                  {' '}<span className="badge">{engineLabel(r.engine)}</span>
                  {' '}— {r.artifactsWritten} artifact(s), {r.iterations} iteration(s)
                  {r.summary && <div style={{ fontSize: 12, marginTop: 4 }}>{r.summary.slice(0, 300)}</div>}
                  {r.error && <div className="error-banner" style={{ fontSize: 12, marginTop: 4 }}>{r.error}</div>}
                  {(r.status === 'failed' || r.status === 'timeout') && (
                    <button style={{ marginTop: 4, fontSize: 12 }} disabled={busy}
                      onClick={() => escalate(r.id)}>
                      Escalate to Debugger
                    </button>
                  )}
                  <div className="tl-meta">
                    {new Date(r.startedAt).toLocaleString()}
                    {r.tracePath && ' · trace saved'}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {!isNew && taskSessions.length > 0 && (
          <div className="field">
            <label>AI worker sessions</label>
            <div className="timeline" style={{ maxHeight: 160, overflowY: 'auto' }}>
              {taskSessions.map(s => (
                <div className="tl-item" key={s.id}>
                  <span className={`badge ${s.status === 'completed' ? 'completed' : s.status === 'failed' || s.status === 'cancelled' ? 'failed' : 'in_progress'}`}>
                    {sessionStatusLabel(s.status)}
                  </span>
                  {' '}<span className="mono dim">{engineLabel(s.backend)}{s.backend === 'demo' ? ' · DEMO' : ''}</span>
                  {s.verifyStatus && <> · checks: <b>{s.verifyStatus}</b></>}
                  {s.resultSummary && <div style={{ fontSize: 12, marginTop: 4 }}>{s.resultSummary.slice(0, 300)}</div>}
                  <div className="tl-meta">{new Date(s.createdAt).toLocaleString()}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        {!isNew && history.length > 0 && (
          <div className="field">
            <label>History</label>
            <div className="timeline" style={{ maxHeight: 160, overflowY: 'auto' }}>
              {history.map(ev => (
                <div className="tl-item" key={ev.id}>
                  {ev.message}
                  <div className="tl-meta">{ev.actor} · {new Date(ev.createdAt).toLocaleString()}</div>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="modal-actions">
          <button onClick={onClose}>Close</button>
          <button className="primary" onClick={save} disabled={busy || !title.trim()}>
            {isNew ? 'Create' : 'Save'}
          </button>
        </div>
      </div>
    </div>
  );
}
