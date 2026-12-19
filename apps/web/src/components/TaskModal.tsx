import { useEffect, useState } from 'react';
import { useApp } from '../store/useApp';
import { api, ApiError } from '../api/client';
import { allowedTransitions, TASK_PRIORITIES } from '@shos/shared';
import type { AgentTask, TaskStatus, ActivityEvent } from '@shos/shared';

// Combined create + detail modal. Detail mode shows the transition
// buttons the status machine allows, plus task event history.

export default function TaskModal({ task, onClose }: { task: AgentTask | null; onClose: () => void }) {
  const { agents, tasks, createTask, updateTask, transitionTask, refreshProject } = useApp();
  const isNew = !task;

  const [title, setTitle] = useState(task?.title ?? '');
  const [description, setDescription] = useState(task?.description ?? '');
  const [assignedAgent, setAssignedAgent] = useState(task?.assignedAgent ?? 'orchestrator');
  const [priority, setPriority] = useState(task?.priority ?? 'medium');
  const [deps, setDeps] = useState<string[]>(task?.dependencies ?? []);
  const [criteria, setCriteria] = useState((task?.acceptanceCriteria ?? []).join('\n'));
  const [history, setHistory] = useState<ActivityEvent[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (task) api.taskEvents(task.id).then(setHistory).catch(() => {});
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
      setErr(e instanceof ApiError ? e.message : String(e));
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

  const depOptions = tasks.filter(t => t.id !== task?.id && t.status !== 'cancelled');

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <h2>{isNew ? 'New Task' : <>Task <span className="badge">{task.id}</span></>}</h2>
        {err && <div className="error-banner" style={{ whiteSpace: 'pre-wrap' }}>{err}</div>}

        {!isNew && (
          <div className="toolbar" style={{ marginBottom: 12 }}>
            <span className={`badge ${task.status}`}>{task.status}</span>
            <span className="grow" />
            {allowedTransitions(task.status).map(to => (
              <button key={to} disabled={busy} onClick={() => doTransition(to)}
                className={to === 'review' || to === 'in_progress' ? 'primary' : ''}>
                → {to}
              </button>
            ))}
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
