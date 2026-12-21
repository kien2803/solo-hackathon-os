import { useEffect, useState } from 'react';
import { api } from '../api/client';
import { useApp } from '../store/useApp';
import type { Agent } from '@shos/shared';

// Right-panel inspector (Blueprint §3.6): the selected agent's status,
// assigned skills, effective tools (suggested ∩ capabilities), current
// execution and pending approvals — the audit surface, not a control.
export default function AgentInspector({ agent }: { agent: Agent | null }) {
  const { executions, approvals, tasks } = useApp();
  const [skills, setSkills] = useState<Awaited<ReturnType<typeof api.agentSkills>> | null>(null);

  useEffect(() => {
    setSkills(null);
    if (agent) api.agentSkills(agent.id).then(setSkills).catch(() => setSkills(null));
  }, [agent?.id]);

  if (!agent) {
    return <div className="inspector-empty">Select a task or session to inspect its agent.</div>;
  }

  const activeSession = executions.find(e => e.agentId === agent.id
    && ['dispatched', 'running', 'awaiting_collection'].includes(e.status));
  const pendingForAgent = approvals.filter(a => a.status === 'pending');
  const agentTasks = tasks.filter(t => t.assignedAgent === agent.id
    && ['pending', 'in_progress', 'review'].includes(t.status));

  return (
    <div className="inspector">
      <h3>{agent.name}</h3>
      <div className="inspector-section">
        <div className="dim">{agent.role}</div>
        <span className={`badge ${agent.status}`}>{agent.status}</span>
      </div>

      <div className="inspector-section">
        <h4>Skills assigned</h4>
        {(skills?.assignments ?? []).map(id => (
          <div className="row-line" key={id}><span className="mono">{id}</span></div>
        ))}
        {(skills?.assignments ?? []).length === 0 && <div className="dim">none — legacy prompt fallback</div>}
        {(skills?.resolved.warnings ?? []).map((w, i) => (
          <div className="dim warn" key={i}>⚠ {w}</div>
        ))}
      </div>

      <div className="inspector-section">
        <h4>Effective tools</h4>
        <div className="dim">suggested ∩ capabilities</div>
        {(skills?.resolved.toolNames ?? []).map(t => (
          <span className="badge" key={t} style={{ marginRight: 4 }}>{t}</span>
        ))}
        {(skills?.resolved.toolNames ?? []).length === 0 && <div className="dim">no tools available</div>}
      </div>

      <div className="inspector-section">
        <h4>Current work</h4>
        {agentTasks.map(t => (
          <div className="row-line" key={t.id}>
            <span className={`badge ${t.status}`}>{t.status}</span> {t.title}
          </div>
        ))}
        {activeSession && (
          <div className="row-line">
            <span className={`badge ${activeSession.status}`}>{activeSession.status}</span>
            {' '}session <span className="mono">{activeSession.id.slice(0, 14)}…</span>
            {' '}({activeSession.backend})
          </div>
        )}
        {agentTasks.length === 0 && !activeSession && <div className="dim">idle</div>}
      </div>

      <div className="inspector-section">
        <h4>Pending approvals</h4>
        <div className="dim">{pendingForAgent.length} awaiting Founder decision</div>
      </div>
    </div>
  );
}
