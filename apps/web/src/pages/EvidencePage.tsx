import { useState } from 'react';
import { useApp } from '../store/useApp';
import { ApiError, api } from '../api/client';
import type { EvidenceKind, EvidenceStatus } from '@shos/shared';

const KINDS: EvidenceKind[] = ['claim', 'observation', 'benchmark', 'demo_assertion'];

export default function EvidencePage() {
  const { evidence, currentProjectId, createEvidence, updateEvidence, refreshProject } = useApp();
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');
  const [filter, setFilter] = useState<EvidenceStatus | 'all'>('all');
  const [form, setForm] = useState({ kind: 'claim' as EvidenceKind, statement: '', source: '', notes: '' });
  const [busy, setBusy] = useState(false);

  const list = filter === 'all' ? evidence : evidence.filter(e => e.status === filter);
  const unverified = evidence.filter(e => e.status === 'unverified' || e.status === 'unknown').length;

  const submit = async () => {
    setBusy(true); setErr('');
    try {
      await createEvidence({
        kind: form.kind, statement: form.statement,
        source: form.source || undefined, notes: form.notes || undefined,
      });
      setForm({ kind: 'claim', statement: '', source: '', notes: '' });
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e));
    } finally { setBusy(false); }
  };

  const setStatus = async (id: string, status: EvidenceStatus, needsSource?: boolean) => {
    setErr('');
    const source = needsSource ? (window.prompt('Source for this verification (required)') ?? '') : undefined;
    if (needsSource && !source) { setErr('verification requires a source'); return; }
    try { await updateEvidence(id, { status, ...(source ? { source } : {}) }); }
    catch (e) { setErr(e instanceof ApiError ? e.message : String(e)); }
  };

  const readiness = async () => {
    if (!currentProjectId) return;
    setBusy(true); setErr(''); setNote('');
    try {
      const r = await api.generateReadinessReport(currentProjectId);
      setNote(`Readiness: ${r.verdict.replace('_', ' ')} — report at ${r.report.path} (v${r.report.version}), checklist at ${r.checklist.path}.`);
      await refreshProject();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e));
    } finally { setBusy(false); }
  };

  return (
    <div>
      <h1 className="page-title">Evidence Register</h1>
      <p className="page-sub">
        Every claim the pitch makes is a record here. Agents record; humans verify —
        <b> verified requires a source</b>. Wrong entries are refuted, never deleted.
      </p>
      {err && <div className="error-banner">{err}</div>}
      {note && <div className="dim" style={{ marginBottom: 10, fontSize: 12 }}>{note}</div>}

      <div className="card" style={{ marginBottom: 14 }}>
        <div style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
          <select value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value as EvidenceKind })}>
            {KINDS.map(k => <option key={k} value={k}>{k}</option>)}
          </select>
          <input style={{ flex: 2, minWidth: 220 }} placeholder="statement — the claim being made"
            value={form.statement} onChange={e => setForm({ ...form, statement: e.target.value })} />
          <input style={{ flex: 1, minWidth: 160 }} placeholder="source (url, interview, run)"
            value={form.source} onChange={e => setForm({ ...form, source: e.target.value })} />
          <button className="primary" disabled={busy || !form.statement.trim()} onClick={submit}>
            + Record
          </button>
        </div>
        <div className="dim" style={{ fontSize: 12 }}>
          {evidence.length} record(s) — {unverified} unverified/unknown
          <span className="grow" />
          <button onClick={readiness} disabled={busy} style={{ marginLeft: 8 }}>
            ✓ Readiness report
          </button>
        </div>
      </div>

      <div className="toolbar">
        <button className={filter === 'all' ? 'primary' : ''} onClick={() => setFilter('all')}>All</button>
        <button className={filter === 'unverified' ? 'primary' : ''} onClick={() => setFilter('unverified')}>Unverified</button>
        <button className={filter === 'verified' ? 'primary' : ''} onClick={() => setFilter('verified')}>Verified</button>
        <button className={filter === 'refuted' ? 'primary' : ''} onClick={() => setFilter('refuted')}>Refuted</button>
        <button className={filter === 'unknown' ? 'primary' : ''} onClick={() => setFilter('unknown')}>Unknown</button>
      </div>

      {list.map(e => (
        <div className="card" key={e.id} style={{ marginBottom: 10 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <span className="badge">{e.kind}</span>
            <span className={`badge ${e.status}`}>{e.status}</span>
            <span className="grow" />
            <span className="mono dim" style={{ fontSize: 11 }}>{e.id}</span>
          </div>
          <div style={{ fontSize: 14, margin: '8px 0 4px' }}>{e.statement}</div>
          <div className="dim" style={{ fontSize: 12, marginBottom: 8 }}>
            {e.source ? <>source: {e.source} · </> : 'no source · '}
            by {e.createdBy} · {new Date(e.createdAt).toLocaleString()}
            {e.notes && <> · {e.notes}</>}
          </div>
          {(e.status === 'unverified' || e.status === 'unknown') && (
            <div style={{ display: 'flex', gap: 8 }}>
              <button className="primary" onClick={() => setStatus(e.id, 'verified', true)}>Verify</button>
              <button className="danger" onClick={() => setStatus(e.id, 'refuted')}>Refute</button>
              {e.status === 'unverified' && <button onClick={() => setStatus(e.id, 'unknown')}>Mark unknown</button>}
            </div>
          )}
        </div>
      ))}
      {list.length === 0 && (
        <div className="empty">
          {evidence.length === 0
            ? 'No evidence recorded yet — every pitch claim should land here.'
            : 'Nothing matches this filter.'}
        </div>
      )}
    </div>
  );
}
