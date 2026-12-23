import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api/client';
import { useApp } from '../store/useApp';
import type { Agent } from '@shos/shared';
import { agentStatusLabel, creditsLabel, engineLabel, friendlyError, sessionStatusLabel, taskStatusLabel } from '../labels';
import CreditBar from './CreditBar';

// Right-panel inspector (Blueprint §3.6): the selected agent's status,
// assigned skills, effective tools (suggested ∩ capabilities), current
// execution and pending approvals — the audit surface, not a control.
export default function AgentInspector({ agent }: { agent: Agent | null }) {
  const { executions, approvals, tasks, refreshProject } = useApp();
  const navigate = useNavigate();
  const [skills, setSkills] = useState<Awaited<ReturnType<typeof api.agentSkills>> | null>(null);
  // Devin-agent-runtime: per-agent ACU budget panel — internal allocation
  // on the shared Devin account, never the account's real quota.
  const [usage, setUsage] = useState<import('@shos/shared').AgentUsageSummary | null>(null);
  const [budgetInput, setBudgetInput] = useState('');
  const [usageErr, setUsageErr] = useState('');

  const loadUsage = (agentId: string) =>
    api.agentUsage()
      .then(list => setUsage(list.find(u => u.agentId === agentId) ?? null))
      .catch(() => setUsage(null));

  useEffect(() => {
    setSkills(null); setUsage(null); setUsageErr(''); setBudgetInput('');
    if (agent) {
      api.agentSkills(agent.id).then(setSkills).catch(() => setSkills(null));
      loadUsage(agent.id);
    }
  }, [agent?.id]);

  const setAgentBudget = async () => {
    if (!agent) return;
    const v = Number(budgetInput);
    if (!Number.isFinite(v) || v <= 0) { setUsageErr('enter a positive ACU number'); return; }
    try {
      await api.setBudgetPolicy({ scope: 'agent', scopeId: agent.id, metric: 'acus', maxValue: v });
      setUsageErr(''); setBudgetInput('');
      await loadUsage(agent.id);
    } catch (e) { setUsageErr(friendlyError(e)); }
  };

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
        <span className={`badge ${agent.status}`}>{agentStatusLabel(agent.status)}</span>
        {' '}
        {/* Founder pause/resume — a paused agent refuses new runs and
            replies; audited as an agent status change. */}
        <button className="ghost" onClick={async () => {
          await api.updateAgent(agent.id, {
            status: agent.status === 'paused' ? 'idle' : 'paused',
          });
          await refreshProject();
        }}>{agent.status === 'paused' ? 'resume' : 'pause'}</button>
      </div>

      <div className="inspector-section">
        <h4>Skills assigned</h4>
        {(skills?.assignments ?? []).map(a => (
          <div className="row-line" key={a.skillId}><span className="mono">{a.skillId}</span></div>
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
            <span className={`badge ${t.status}`}>{taskStatusLabel(t.status)}</span> {t.title}
          </div>
        ))}
        {activeSession && (
          <div className="row-line">
            <span className={`badge ${activeSession.status}`}>{sessionStatusLabel(activeSession.status)}</span>
            {' '}<span className="mono">{activeSession.id.slice(0, 14)}…</span>
            {' '}({engineLabel(activeSession.backend)})
          </div>
        )}
        {agentTasks.length === 0 && !activeSession && <div className="dim">idle</div>}
      </div>

      <div className="inspector-section">
        <h4 title="Devin's billing units are ACU (AI credits). The budget you set here is yours — it caps how much of the shared account this agent may spend.">
          {creditsLabel()} <span className="dim" style={{ cursor: 'help' }}>?</span>
        </h4>
        {usage && (
          <>
            <CreditBar used={usage.usedAcu} budget={usage.allocatedAcu} held={usage.reservedAcu} />
            <div className="dim">
              {usage.activeSessions} AI worker(s) running
              {' · '}{usage.tasks.completed} done / {usage.tasks.failed} failed / {usage.tasks.running} in progress
            </div>
          </>
        )}
        <div className="toolbar" style={{ marginTop: 6 }}>
          <input placeholder={`${creditsLabel()} budget`} value={budgetInput}
            onChange={e => setBudgetInput(e.target.value)}
            style={{ width: 110 }} type="number" min="0" />
          <button className="ghost" onClick={setAgentBudget}>set</button>
        </div>
        {usageErr && <div className="dim warn">{usageErr}</div>}
      </div>

      <div className="inspector-section">
        <h4>Recent AI work</h4>
        {executions.filter(e => e.agentId === agent.id).slice(0, 5).map(s => (
          <div className="row-line" key={s.id} style={{ cursor: 'pointer' }}
            onClick={() => navigate(`/studio?session=${s.id}`)}>
            <span className={`badge ${s.status}`}>{sessionStatusLabel(s.status)}</span>
            {' '}<span className="mono dim">{engineLabel(s.backend)}</span>
            {' '}<span className="mono dim">{s.id.slice(0, 12)}…</span>
          </div>
        ))}
        {executions.filter(e => e.agentId === agent.id).length === 0 &&
          <div className="dim">no AI work yet</div>}
      </div>

      <div className="inspector-section">
        <h4>Pending approvals</h4>
        <div className="dim">{pendingForAgent.length} awaiting Founder decision</div>
      </div>
    </div>
  );
}
