import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../store/useApp';
import { api } from '../api/client';
import type { ProviderInfo, ProviderCheckResult } from '@shos/shared';
import { agentStatusLabel } from '../labels';

// Primary deliverable each Dreamer role is accountable for.
const DELIVERABLE: Record<string, string> = {
  orchestrator: 'reports/progress-report.md',
  research: 'research/problem-brief.md',
  innovator: 'innovation/solution-concept.md',
  architect: 'architecture/solution-architecture.md',
  builder: 'implementation/mvp-build-plan.md',
  evaluator: 'testing/jury-review.md',
  debugger: 'testing/failure-analysis.md',
};

export default function AgentsPage() {
  const { agents, tasks, refreshProject } = useApp();
  const navigate = useNavigate();
  const [provider, setProvider] = useState<ProviderInfo | null>(null);
  const [providerCheck, setProviderCheck] = useState<ProviderCheckResult | null>(null);
  const [testingProvider, setTestingProvider] = useState(false);

  useEffect(() => {
    api.providerInfo().then(setProvider).catch(() => {});
  }, []);
  const taskTitle = (id: string | null) =>
    id ? tasks.find(t => t.id === id)?.title ?? id : null;

  const testProvider = async () => {
    setTestingProvider(true);
    setProviderCheck(null);
    try {
      setProviderCheck(await api.testProvider());
    } catch (e) {
      setProviderCheck({
        ok: false, demo: false, provider: provider?.name ?? 'unknown',
        model: provider?.model ?? null, latencyMs: null,
        message: (e as Error).message || 'The provider check request failed.',
      });
    } finally {
      setTestingProvider(false);
    }
  };

  const setStatus = async (id: string, status: 'idle' | 'paused') => {
    await api.updateAgent(id, { status });
    await refreshProject();
  };

  return (
    <div>
      <h1 className="page-title">Agent Team</h1>
      <p className="page-sub">
        The Dreamer operating team: problem → concept → architecture → build plan →
        jury review, with the Debugger on call. Capabilities are the tool allowlist
        the execution engine enforces — agents cannot self-grant more.
      </p>
      {provider && (
        <div className="card" style={{ marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {provider.demo
              ? <span className="badge demo">DEMO MODE — no real LLM</span>
              : <span className="badge">LLM: {provider.model ?? provider.name}</span>}
            <span className="grow" />
            <button onClick={testProvider} disabled={testingProvider}>
              {testingProvider ? 'Testing provider…' : 'Test provider connection'}
            </button>
          </div>
          <p className="dim" style={{ fontSize: 12, margin: '10px 0 0' }}>
            The check sends one fixed, minimal request. Credentials remain on the server and are never returned to this page.
          </p>
          {providerCheck && (
            <div style={{ marginTop: 10, fontSize: 13 }}>
              <span className={`badge ${providerCheck.ok ? 'approved' : providerCheck.demo ? 'demo' : 'error'}`}>
                {providerCheck.ok ? 'CONNECTED' : providerCheck.demo ? 'DEMO — NOT TESTED' : 'NOT CONNECTED'}
              </span>
              {' '}{providerCheck.message}
              {providerCheck.latencyMs !== null && (
                <span className="dim">{' '}· {providerCheck.latencyMs} ms</span>
              )}
            </div>
          )}
        </div>
      )}

      <div className="grid cols-2">
        {agents.map(a => (
          <div className="card" key={a.id}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
              <h3 style={{ margin: 0, textTransform: 'none', letterSpacing: 0, fontSize: 15, color: 'var(--text)' }}>
                {a.name}
              </h3>
              <span className={`badge ${a.status}`}>{agentStatusLabel(a.status)}</span>
              <span className="grow" />
              {provider && (provider.demo
                ? <span className="badge demo">DEMO MODE</span>
                : <span className="badge">{provider.model ?? provider.name}</span>)}
            </div>
            <div className="dim" style={{ fontSize: 12, marginBottom: 8 }}>{a.role}</div>
            <p style={{ fontSize: 13, margin: '0 0 10px' }}>{a.description}</p>
            {DELIVERABLE[a.id] && (
              <div className="mono dim" style={{ fontSize: 12, marginBottom: 10 }}>
                delivers → {DELIVERABLE[a.id]}
              </div>
            )}
            <div style={{ marginBottom: 10 }}>
              {a.capabilities.map(c => <span key={c} className="badge" style={{ marginRight: 4 }}>{c}</span>)}
            </div>
            {a.currentTaskId && (
              <div className="mono dim" style={{ fontSize: 12, marginBottom: 8 }}>
                working on: {taskTitle(a.currentTaskId)}
              </div>
            )}
            <div style={{ display: 'flex', gap: 8 }}>
              <button onClick={() => navigate(`/chat/${a.id}`)}>💬 Chat</button>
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
