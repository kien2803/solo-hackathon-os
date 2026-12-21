import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { useApp } from '../store/useApp';
import type { BudgetPolicy, UsageRecord } from '@shos/shared';

type UsageData = Awaited<ReturnType<typeof api.projectUsage>>;

const SOURCE_LABEL: Record<string, string> = {
  actual: 'actual', estimated: 'estimated', unavailable: 'unavailable',
};

function fmtTokens(r: UsageRecord): string {
  if (r.inputTokens == null && r.outputTokens == null) return '—';
  return `${r.inputTokens ?? 0}↑ ${r.outputTokens ?? 0}↓`;
}

export default function UsagePage() {
  const { currentProjectId, agents } = useApp();
  const [data, setData] = useState<UsageData | null>(null);
  const [agentRows, setAgentRows] = useState<import('@shos/shared').AgentUsageSummary[]>([]);
  const [devin, setDevin] = useState<Awaited<ReturnType<typeof api.devinUsage>> | null>(null);
  const [err, setErr] = useState('');
  const [scope, setScope] = useState<BudgetPolicy['scope']>('devin_sessions');
  const [scopeId, setScopeId] = useState('');
  const [metric, setMetric] = useState<BudgetPolicy['metric']>('sessions');
  const [maxValue, setMaxValue] = useState('2');
  // Record filters — agent + date range (spec §5: filter by agent,
  // project and time window; the page is already project-scoped).
  const [filterAgent, setFilterAgent] = useState('');
  const [filterFrom, setFilterFrom] = useState('');
  const [filterTo, setFilterTo] = useState('');

  const load = useCallback(async () => {
    if (!currentProjectId) { setData(null); return; }
    try {
      const [u, a, d] = await Promise.all([
        api.projectUsage(currentProjectId),
        api.agentUsage(currentProjectId),
        api.devinUsage(),
      ]);
      setData(u); setAgentRows(a); setDevin(d); setErr('');
    } catch (e) { setErr((e as Error).message); }
  }, [currentProjectId]);

  useEffect(() => { load(); }, [load]);

  const addPolicy = async () => {
    const v = Number(maxValue);
    if (!Number.isFinite(v) || v <= 0) { setErr('max value must be positive'); return; }
    try {
      await api.setBudgetPolicy({ scope, scopeId: scopeId || undefined, metric, maxValue: v });
      await load();
    } catch (e) { setErr((e as Error).message); }
  };

  if (!currentProjectId) {
    return <div><h1 className="page-title">Usage</h1><p className="empty">Select a project first.</p></div>;
  }

  const records = (data?.records ?? []).filter(r => {
    if (filterAgent && r.agentId !== filterAgent) return false;
    if (filterFrom && r.createdAt.slice(0, 10) < filterFrom) return false;
    if (filterTo && r.createdAt.slice(0, 10) > filterTo) return false;
    return true;
  });
  // Daily history — bucket the (filtered) records by day so the founder
  // sees usage over time, not just a flat list.
  const daily = [...records.reduce((m, r) => {
    if (r.metricSource !== 'actual') return m; // only confirmed figures sum
    const day = r.createdAt.slice(0, 10);
    const d = m.get(day) ?? { day, acu: 0, tokens: 0, sessions: 0 };
    if (r.kind === 'devin_acu') d.acu += r.units ?? 0;
    else if (r.kind === 'llm_tokens')
      d.tokens += (r.inputTokens ?? 0) + (r.outputTokens ?? 0);
    else if (r.kind === 'session_count') d.sessions += r.units ?? 1;
    m.set(day, d);
    return m;
  }, new Map<string, { day: string; acu: number; tokens: number; sessions: number }>())
    .values()].sort((a, b) => b.day.localeCompare(a.day));

  const sum = data?.summary;
  return (
    <div>
      <h1 className="page-title">Usage &amp; Budget</h1>
      <p className="page-sub">
        Provider consumption ledger — actual, estimated and unavailable metrics are
        labelled distinctly. Only <b>actual</b> figures count against budgets.
      </p>
      {err && <div className="card error-banner">{err}</div>}

      {sum && (
        <div className="stats-row">
          <div className="stat card">
            <div className="stat-num">{sum.llmTokens.tokens.toLocaleString()}</div>
            <div className="stat-label">LLM tokens (actual)</div>
          </div>
          <div className="stat card">
            <div className="stat-num">{sum.devinAcus.units.toLocaleString()}</div>
            <div className="stat-label">Devin ACU (actual)</div>
          </div>
          <div className="stat card">
            <div className="stat-num">{sum.sessions.count}</div>
            <div className="stat-label">Execution sessions</div>
          </div>
          <div className="stat card">
            <div className="stat-num">{sum.estimated.count}</div>
            <div className="stat-label">Estimated records</div>
          </div>
          <div className="stat card">
            <div className="stat-num">{sum.unavailable.count}</div>
            <div className="stat-label">Unavailable metrics</div>
          </div>
        </div>
      )}

      <h2>Devin account vs internal allocation</h2>
      <div className="card">
        {devin ? (
          <>
            <div className="row-line">
              <span className={`badge ${devin.configured ? 'completed' : 'failed'}`}>
                {devin.configured ? 'devin configured' : 'devin not configured'}
              </span>
              {' '}account quota: <b>{devin.account.source}</b>
              {' — '}consumed <b>{devin.account.consumedUnits}</b> ACU (actual)
              {devin.account.heldUnits > 0 && <>{' · '}<b>{devin.account.heldUnits}</b> in-flight</>}
            </div>
            <div className="dim" style={{ marginTop: 4 }}>{devin.account.note}</div>
            <div className="row-line" style={{ marginTop: 6 }}>
              internal: global budget <b>{devin.internal.globalBudget ?? '—'}</b>
              {' · '}session cap <b>{devin.internal.sessionCap ?? '—'}</b>
              {' · '}concurrency <b>{devin.internal.concurrencyLimit ?? '—'}</b>
            </div>
          </>
        ) : <div className="dim">loading…</div>}
      </div>

      <h2>Per-agent ACU allocation</h2>
      <div className="card">
        <table className="table">
          <thead>
            <tr><th>Agent</th><th>Allocated</th><th>Used</th><th>Reserved</th><th>Remaining</th>
              <th>Sessions</th><th>Tasks ✓/✗/▶</th></tr>
          </thead>
          <tbody>
            {agentRows.map(a => (
              <tr key={a.agentId}>
                <td>{a.agentName} <span className="mono dim">({a.agentId})</span></td>
                <td>{a.allocatedAcu ?? '—'}</td>
                <td>{a.usedAcu}</td>
                <td>{a.reservedAcu}</td>
                <td>
                  {a.remainingAcu ?? '—'}
                  {a.remainingAcu != null && a.allocatedAcu != null &&
                    a.remainingAcu <= a.allocatedAcu * 0.2 &&
                    <span className="badge failed" style={{ marginLeft: 6 }}>low</span>}
                </td>
                <td>{a.activeSessions}</td>
                <td>{a.tasks.completed}/{a.tasks.failed}/{a.tasks.running}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Budget policies</h2>
      <div className="card">
        <div className="toolbar">
          <select value={scope} onChange={e => setScope(e.target.value as BudgetPolicy['scope'])}>
            <option value="devin_sessions">devin_sessions</option>
            <option value="project">project</option>
            <option value="agent">agent</option>
            <option value="task">task</option>
          </select>
          {(scope === 'agent' || scope === 'task' || scope === 'project') && (
            scope === 'agent' ? (
              <select value={scopeId} onChange={e => setScopeId(e.target.value)}>
                <option value="">— agent —</option>
                {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
            ) : (
              <input placeholder={scope === 'project' ? 'project id' : 'task id'}
                value={scopeId} onChange={e => setScopeId(e.target.value)} style={{ width: 160 }} />
            )
          )}
          <select value={metric} onChange={e => setMetric(e.target.value as BudgetPolicy['metric'])}>
            <option value="sessions">sessions</option>
            <option value="total_tokens">total tokens</option>
            <option value="acus">ACU</option>
            <option value="cost">cost</option>
          </select>
          <input placeholder="max" value={maxValue} onChange={e => setMaxValue(e.target.value)}
            style={{ width: 80 }} type="number" min="0" />
          <button onClick={addPolicy}>Add policy</button>
        </div>
        {(data?.policies ?? []).length === 0 && <div className="empty">No budget policies — spending is uncapped.</div>}
        {(data?.policies ?? []).map(p => (
          <div className="row-line" key={p.id}>
            <span className="badge">{p.scope}{p.scopeId ? `:${p.scopeId}` : ''}</span>
            <span>{p.metric} ≤ {p.maxValue}</span>
            <span className="dim">{new Date(p.createdAt).toLocaleDateString()}</span>
            <button className="ghost" onClick={async () => {
              await api.deleteBudgetPolicy(p.id); await load();
            }}>remove</button>
          </div>
        ))}
      </div>

      <h2>Daily usage</h2>
      <div className="card">
        {daily.length === 0
          ? <div className="empty">No usage in the selected window.</div>
          : (
            <table className="table">
              <thead><tr><th>Day</th><th>Devin ACU</th><th>LLM tokens</th><th>Sessions</th></tr></thead>
              <tbody>
                {daily.map(d => (
                  <tr key={d.day}>
                    <td className="mono">{d.day}</td>
                    <td>{d.acu || '—'}</td>
                    <td>{d.tokens || '—'}</td>
                    <td>{d.sessions || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
      </div>

      <h2>Records</h2>
      <div className="card">
        <div className="toolbar" style={{ marginBottom: 8 }}>
          <select value={filterAgent} onChange={e => setFilterAgent(e.target.value)}>
            <option value="">all agents</option>
            {agents.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <label className="dim">from</label>
          <input type="date" value={filterFrom} onChange={e => setFilterFrom(e.target.value)} />
          <label className="dim">to</label>
          <input type="date" value={filterTo} onChange={e => setFilterTo(e.target.value)} />
          {(filterAgent || filterFrom || filterTo) && (
            <button className="ghost" onClick={() => {
              setFilterAgent(''); setFilterFrom(''); setFilterTo('');
            }}>clear</button>
          )}
        </div>
        <table className="table">
          <thead>
            <tr><th>When</th><th>Provider</th><th>Kind</th><th>Agent</th><th>Tokens</th><th>Units</th><th>Source</th></tr>
          </thead>
          <tbody>
            {records.map(r => (
              <tr key={r.id}>
                <td className="dim">{new Date(r.createdAt).toLocaleString()}</td>
                <td>{r.provider}{r.model ? `/${r.model}` : ''}</td>
                <td><span className="badge">{r.kind}</span></td>
                <td className="mono">{r.agentId ?? '—'}</td>
                <td>{fmtTokens(r)}</td>
                <td>{r.units != null ? r.units : '—'}{r.costEstimate != null ? ` ($${r.costEstimate.toFixed(4)} est.)` : ''}</td>
                <td><span className={`badge source-${r.metricSource}`}>{SOURCE_LABEL[r.metricSource]}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
        {records.length === 0 && <div className="empty">No usage recorded yet.</div>}
      </div>
    </div>
  );
}
