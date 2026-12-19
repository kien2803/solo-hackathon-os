import { useApp } from '../store/useApp';
import { api } from '../api/client';

export default function AgentsPage() {
  const { agents, tasks, refreshProject } = useApp();
  const taskTitle = (id: string | null) =>
    id ? tasks.find(t => t.id === id)?.title ?? id : null;

  const setStatus = async (id: string, status: 'idle' | 'paused') => {
    await api.updateAgent(id, { status });
    await refreshProject();
  };

  return (
    <div>
      <h1 className="page-title">Agent Team</h1>
      <p className="page-sub">
        The specialized team. Capabilities are the tool allowlist enforced by the
        execution engine — agents cannot self-grant more.
      </p>

      <div className="grid cols-2">
        {agents.map(a => (
          <div className="card" key={a.id}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
              <h3 style={{ margin: 0, textTransform: 'none', letterSpacing: 0, fontSize: 15, color: 'var(--text)' }}>
                {a.name}
              </h3>
              <span className={`badge ${a.status}`}>{a.status}</span>
              <span className="grow" />
              {a.model ? <span className="badge">{a.model}</span>
                : <span className="badge demo">DEMO MODE</span>}
            </div>
            <div className="dim" style={{ fontSize: 12, marginBottom: 8 }}>{a.role}</div>
            <p style={{ fontSize: 13, margin: '0 0 10px' }}>{a.description}</p>
            <div style={{ marginBottom: 10 }}>
              {a.capabilities.map(c => <span key={c} className="badge" style={{ marginRight: 4 }}>{c}</span>)}
            </div>
            {a.currentTaskId && (
              <div className="mono dim" style={{ fontSize: 12, marginBottom: 8 }}>
                working on: {taskTitle(a.currentTaskId)}
              </div>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              {a.status === 'paused'
                ? <button onClick={() => setStatus(a.id, 'idle')}>Resume</button>
                : <button onClick={() => setStatus(a.id, 'paused')} disabled={a.status === 'working'}>Pause</button>}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
