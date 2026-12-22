import { useCallback, useEffect, useState } from 'react';
import { api } from '../api/client';
import { useApp } from '../store/useApp';
import type { BudgetPolicy, UsageRecord } from '@shos/shared';
import { creditsLabel, friendlyError, metricSourceLabel, usageKindLabel } from '../labels';

type UsageData = Awaited<ReturnType<typeof api.projectUsage>>;

const SCOPE_LABEL: Record<BudgetPolicy['scope'], string> = {
  devin_sessions: 'Max parallel AI workers',
  project: 'Per project',
  agent: 'Per agent',
  task: 'Per task',
};
const METRIC_LABEL: Record<BudgetPolicy['metric'], () => string> = {
  acus: creditsLabel,
  total_tokens: () => 'Tokens',
  sessions: () => 'Sessions',
  cost: () => 'Cost estimate',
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
    } catch (e) { setErr(friendlyError(e)); }
  }, [currentProjectId]);

  useEffect(() => { load(); }, [load]);

  const addPolicy = async () => {
    const v = Number(maxValue);
    if (!Number.isFinite(v) || v <= 0) { setErr('max value must be positive'); return; }
    try {
      await api.setBudgetPolicy({ scope, scopeId: scopeId || undefined, metric, maxValue: v });
      await load();
    } catch (e) { setErr(friendlyError(e)); }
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
      <h1 className="page-title">AI spend &amp; budgets</h1>
      <p className="page-sub">
        What your AI team has consumed — <b>Confirmed</b> figures come from the provider,
        <b> Estimated</b> is a labelled guess, <b>Not reported</b> means the provider
        gave no number. Only confirmed figures count against budgets.
      </p>
      {err && <div className="card error-banner">{err}</div>}

      {sum && (() => {
        const budgeted = agentRows.filter(a => a.allocatedAcu != null);
        const creditsLeft = budgeted.reduce((n, a) => n + (a.remainingAcu ?? 0), 0);
        const held = agentRows.reduce((n, a) => n + a.reservedAcu, 0);
        return (
          <div className="stats-row">
            <div className="stat card">
              <div className="stat-num">{sum.devinAcus.units.toLocaleString()}</div>
              <div className="stat-label">{creditsLabel()} used</div>
            </div>
            <div className="stat card">
              <div className="stat-num">{budgeted.length ? creditsLeft.toLocaleString() : '—'}</div>
              <div className="stat-label">{creditsLabel()} left{budgeted.length ? '' : ' (no budgets set)'}</div>
            </div>
            <div className="stat card">
              <div className="stat-num">{held.toLocaleString()}</div>
              <div className="stat-label">Held for running work</div>
            </div>
            <div className="stat card">
              <div className="stat-num">{sum.sessions.count}</div>
              <div className="stat-label">AI worker sessions</div>
            </div>
            <div className="stat card">
              <div className="stat-num">{sum.llmTokens.tokens.toLocaleString()}</div>
              <div className="stat-label">LLM tokens (confirmed)</div>
            </div>
            <div className="stat card">
              <div className="stat-num">{sum.estimated.count + sum.unavailable.count}</div>
              <div className="stat-label">Estimated / unreported</div>
            </div>
          </div>
        );
      })()}

      <h2>Devin account vs your budgets</h2>
      <div className="card">
        {devin ? (
          <>
            <div className="row-line">
              <span className={`badge ${devin.configured ? 'completed' : 'failed'}`}>
                {devin.configured ? 'Devin connected' : 'Devin not connected'}
              </span>
              {' '}account quota: <b>not reported by Devin</b>
              {' — '}consumed <b>{devin.account.consumedUnits}</b> {creditsLabel()} (confirmed)
              {devin.account.heldUnits > 0 && <>{' · '}<b>{devin.account.heldUnits}</b> held for running work</>}
            </div>
            <div className="dim" style={{ marginTop: 4 }}>{devin.account.note}</div>
            <div className="row-line" style={{ marginTop: 6 }}>
              your budgets: global <b>{devin.internal.globalBudget ?? '—'}</b>
              {' · '}per-session cap <b>{devin.internal.sessionCap ?? '—'}</b>
              {' · '}max parallel workers <b>{devin.internal.concurrencyLimit ?? '—'}</b>
            </div>
          </>
        ) : <div className="dim">loading…</div>}
      </div>

      <h2 title="Devin's billing units are ACU (AI credits). 'Held' is reserved for running work — it becomes 'Used' once Devin confirms the real spend, or is released if the run fails.">
        {creditsLabel()} per agent <span className="dim" style={{ fontSize: 12, cursor: 'help' }}>?</span>
      </h2>
      <div className="card">
        <table className="table">
          <thead>
            <tr><th>Agent</th><th>Budget</th><th>Used</th><th>Held</th><th>Left</th>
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
                    <span className="badge failed" style={{ marginLeft: 6 }}>running low</span>}
                </td>
                <td>{a.activeSessions}</td>
                <td>{a.tasks.completed}/{a.tasks.failed}/{a.tasks.running}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Budget rules</h2>
      <div className="card">
        <div className="toolbar">
          <select value={scope} onChange={e => setScope(e.target.value as BudgetPolicy['scope'])}>
            {(Object.keys(SCOPE_LABEL) as BudgetPolicy['scope'][]).map(k => (
              <option key={k} value={k}>{SCOPE_LABEL[k]}</option>
            ))}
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
            {(Object.keys(METRIC_LABEL) as BudgetPolicy['metric'][]).map(k => (
              <option key={k} value={k}>{METRIC_LABEL[k]()}</option>
            ))}
          </select>
          <input placeholder="max" value={maxValue} onChange={e => setMaxValue(e.target.value)}
            style={{ width: 80 }} type="number" min="0" />
          <button onClick={addPolicy}>Add rule</button>
        </div>
        {(data?.policies ?? []).length === 0 && <div className="empty">No budget rules — spending is uncapped.</div>}
        {(data?.policies ?? []).map(p => (
          <div className="row-line" key={p.id}>
            <span className="badge">{SCOPE_LABEL[p.scope]}{p.scopeId ? ` · ${p.scopeId}` : ''}</span>
            <span>{METRIC_LABEL[p.metric]()} ≤ {p.maxValue}</span>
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
          ? <div className="empty">No confirmed usage in the selected window.</div>
          : (
            <table className="table">
              <thead><tr><th>Day</th><th>{creditsLabel()}</th><th>LLM tokens</th><th>Sessions</th></tr></thead>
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

      <h2>Detailed records</h2>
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
                <td><span className="badge">{usageKindLabel(r.kind)}</span></td>
                <td className="mono">{r.agentId ?? '—'}</td>
                <td>{fmtTokens(r)}</td>
                <td>{r.units != null ? r.units : '—'}{r.costEstimate != null ? ` ($${r.costEstimate.toFixed(4)} est.)` : ''}</td>
                <td><span className={`badge source-${r.metricSource}`}>{metricSourceLabel(r.metricSource)}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
        {records.length === 0 && <div className="empty">No usage recorded yet — run a task and its spend will show up here.</div>}
      </div>
    </div>
  );
}
