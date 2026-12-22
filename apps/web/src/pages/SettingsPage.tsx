import { useEffect, useState } from 'react';
import type { SettingsView, SettingsTestResult } from '@shos/shared';
import { api, ApiError } from '../api/client';
import { creditsLabel, friendlyError } from '../labels';

function SourceNote({ source }: { source: 'env' | 'app' | null }) {
  if (source === 'env') {
    return (
      <span className="field-hint">
        Set by environment variables (.env / shell) — those always win.
        Change them there and restart.
      </span>
    );
  }
  if (source === 'app') {
    return <span className="field-hint">Saved on this machine (encrypted).</span>;
  }
  return <span className="field-hint">Not configured yet.</span>;
}

function TestNote({ r }: { r: SettingsTestResult | null }) {
  if (!r) return null;
  return (
    <span className={r.ok ? 'field-hint' : 'field-hint'} style={{ color: r.ok ? 'var(--green)' : 'var(--orange)' }}>
      {r.message}{r.latencyMs !== undefined && ` · ${r.latencyMs} ms`}
    </span>
  );
}

export default function SettingsPage() {
  const [view, setView] = useState<SettingsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = () => api.getSettings().then(setView).catch(e => setError(friendlyError(e)));

  // LLM form
  const [llm, setLlm] = useState({ baseUrl: '', model: '', apiKey: '' });
  const [llmBusy, setLlmBusy] = useState<string | null>(null);
  const [llmTest, setLlmTest] = useState<SettingsTestResult | null>(null);

  // Devin form
  const [devin, setDevin] = useState({ apiKey: '', orgId: '', maxAcu: '' });
  const [devinBusy, setDevinBusy] = useState<string | null>(null);
  const [devinTest, setDevinTest] = useState<SettingsTestResult | null>(null);

  useEffect(() => { load(); }, []);
  useEffect(() => {
    if (view) {
      setLlm(v => ({ ...v, baseUrl: view.llm.baseUrl ?? '', model: view.llm.model ?? '' }));
    }
  }, [view?.llm.baseUrl, view?.llm.model]);

  const guard = async (busy: (v: string | null) => void, key: string, fn: () => Promise<void>) => {
    busy(key); setError(null);
    try { await fn(); } catch (e) {
      setError(e instanceof ApiError && e.code === 'ENV_MANAGED'
        ? 'This setting is managed by environment variables — edit .env or the shell instead.'
        : friendlyError(e));
    } finally { busy(null); }
  };

  const backendLabel = (b: string) => ({
    demo: 'Demo — simulated sessions, no spend',
    devin: `Devin — real cloud sessions (billed in ${creditsLabel()})`,
    orca: 'Orca — local worker CLI',
    disabled: 'Off — real execution disabled',
  } as Record<string, string>)[b] ?? b;

  if (!view) {
    return <div className="setup-guide"><h1 className="page-title">Settings</h1>
      {error ? <div className="error-banner"><span>{error}</span></div> : <p className="dim">Loading…</p>}</div>;
  }

  return (
    <div className="setup-guide">
      <div className="eyebrow">SETTINGS</div>
      <h1 className="page-title">Connect &amp; configure</h1>
      <p className="page-sub">
        Keys are stored encrypted on this machine and never shown again.
        Everything works without them — Demo Mode stays on until you connect.
      </p>
      {error && <div className="error-banner"><span>{error}</span><button onClick={() => setError(null)}>Dismiss</button></div>}

      {/* ── AI reasoning provider ──────────────────────────────────── */}
      <div className="card">
        <h3>
          AI reasoning provider
          <span className={`badge ${view.llm.configured ? 'approved' : 'demo'}`} style={{ float: 'right' }}>
            {view.llm.configured ? 'CONNECTED' : 'DEMO MODE'}
          </span>
        </h3>
        <p className="dim" style={{ fontSize: 12, margin: '0 0 10px' }}>
          Powers agent chat, the Chief of Staff, the Team Reporter and planning.
          Any OpenAI-compatible endpoint works (OpenAI, OpenRouter, Ollama…).
        </p>
        <div className="field">
          <label htmlFor="llm-base">API Base URL</label>
          <input id="llm-base" value={llm.baseUrl} disabled={view.llm.source === 'env'}
            onChange={e => setLlm({ ...llm, baseUrl: e.target.value })}
            placeholder="https://api.openai.com/v1" />
        </div>
        <div className="form-row" style={{ display: 'flex', gap: 12 }}>
          <div className="field">
            <label htmlFor="llm-model">Model</label>
            <input id="llm-model" value={llm.model} disabled={view.llm.source === 'env'}
              onChange={e => setLlm({ ...llm, model: e.target.value })}
              placeholder="gpt-4o-mini" />
          </div>
          <div className="field">
            <label htmlFor="llm-key">API Key</label>
            <input id="llm-key" type="password" value={llm.apiKey} disabled={view.llm.source === 'env'}
              onChange={e => setLlm({ ...llm, apiKey: e.target.value })}
              placeholder={view.llm.apiKeySet ? '••••••••  (saved — leave empty to keep)' : 'sk-…'}
              autoComplete="off" />
          </div>
        </div>
        <SourceNote source={view.llm.source} />
        <div className="setup-actions">
          <button disabled={llmBusy !== null || view.llm.source === 'env'}
            onClick={() => guard(setLlmBusy, 'test', async () => {
              setLlmTest(await api.testLlmSettings(llm.apiKey ? llm : { baseUrl: llm.baseUrl, model: llm.model }));
            })}>
            {llmBusy === 'test' ? 'Testing…' : 'Test connection'}
          </button>
          <button className="primary" disabled={llmBusy !== null || view.llm.source === 'env'}
            onClick={() => guard(setLlmBusy, 'save', async () => {
              setView(await api.saveLlmSettings(llm));
              setLlm(v => ({ ...v, apiKey: '' }));
              setLlmTest(null);
            })}>
            {llmBusy === 'save' ? 'Saving…' : 'Save & connect'}
          </button>
          {view.llm.source === 'app' && (
            <button disabled={llmBusy !== null}
              onClick={() => guard(setLlmBusy, 'clear', async () => {
                setView(await api.clearLlmSettings()); setLlm({ baseUrl: '', model: '', apiKey: '' });
              })}>
              Disconnect
            </button>
          )}
          <TestNote r={llmTest} />
        </div>
      </div>

      {/* ── Devin execution provider ───────────────────────────────── */}
      <div className="card" style={{ marginTop: 14 }}>
        <h3>
          Devin execution provider
          <span className={`badge ${view.devin.configured ? 'approved' : 'pending'}`} style={{ float: 'right' }}>
            {view.devin.configured ? 'CONNECTED' : 'NOT CONNECTED'}
          </span>
        </h3>
        <p className="dim" style={{ fontSize: 12, margin: '0 0 10px' }}>
          Runs real coding sessions in the cloud, billed in {creditsLabel()} on
          your Devin account. Devin uses API-key auth — get yours from the Devin
          dashboard. Give Devin access to the repository you register per project.
        </p>
        <div className="form-row" style={{ display: 'flex', gap: 12 }}>
          <div className="field">
            <label htmlFor="devin-key">Devin API Key</label>
            <input id="devin-key" type="password" value={devin.apiKey} disabled={view.devin.source === 'env'}
              onChange={e => setDevin({ ...devin, apiKey: e.target.value })}
              placeholder={view.devin.apiKeySet ? '••••••••  (saved — leave empty to keep)' : 'devin-…'}
              autoComplete="off" />
          </div>
          <div className="field">
            <label htmlFor="devin-org">Organization ID</label>
            <input id="devin-org" value={devin.orgId} disabled={view.devin.source === 'env'}
              onChange={e => setDevin({ ...devin, orgId: e.target.value })}
              placeholder={view.devin.orgIdMasked ?? 'org-…'} />
          </div>
          <div className="field">
            <label htmlFor="devin-acu">Default session cap (ACU)</label>
            <input id="devin-acu" inputMode="decimal" value={devin.maxAcu} disabled={view.devin.source === 'env'}
              onChange={e => setDevin({ ...devin, maxAcu: e.target.value })}
              placeholder={view.devin.maxAcu !== null ? String(view.devin.maxAcu) : 'e.g. 5 (empty = no cap)'} />
          </div>
        </div>
        <SourceNote source={view.devin.source} />
        <div className="setup-actions">
          <button disabled={devinBusy !== null || view.devin.source === 'env'}
            onClick={() => guard(setDevinBusy, 'test', async () => {
              setDevinTest(await api.testDevinSettings(devin.apiKey || devin.orgId ? devin : {}));
            })}>
            {devinBusy === 'test' ? 'Testing…' : 'Test connection'}
          </button>
          <button className="primary" disabled={devinBusy !== null || view.devin.source === 'env'}
            onClick={() => guard(setDevinBusy, 'save', async () => {
              setView(await api.saveDevinSettings({
                apiKey: devin.apiKey || undefined,
                orgId: devin.orgId || undefined,
                maxAcu: devin.maxAcu.trim() === '' ? null : Number(devin.maxAcu),
              }));
              setDevin(v => ({ ...v, apiKey: '' }));
              setDevinTest(null);
            })}>
            {devinBusy === 'save' ? 'Saving…' : 'Save & connect'}
          </button>
          {view.devin.source === 'app' && (
            <button disabled={devinBusy !== null}
              onClick={() => guard(setDevinBusy, 'clear', async () => {
                setView(await api.clearDevinSettings()); setDevin({ apiKey: '', orgId: '', maxAcu: '' });
              })}>
              Disconnect
            </button>
          )}
          <TestNote r={devinTest} />
        </div>
        <span className="field-hint">
          After connecting, register a repository on the Dashboard and set agent
          budgets on the Usage page. Real sessions always ask for your
          confirmation before spending.
        </span>
      </div>

      {/* ── Default execution backend ──────────────────────────────── */}
      <div className="card" style={{ marginTop: 14 }}>
        <h3>How real work runs</h3>
        <p className="dim" style={{ fontSize: 12, margin: '0 0 10px' }}>
          The default execution engine for tasks that don't pick one.
          A project can override it on the Dashboard.
        </p>
        <div className="field">
          <select
            value={view.execBackend.value}
            disabled={view.execBackend.source === 'env'}
            onChange={e => {
              const v = e.target.value;
              guard(setDevinBusy, 'backend', async () => {
                setView(await api.setExecBackend(v));
              });
            }}
          >
            {['demo', 'devin', 'orca', 'disabled'].map(b => (
              <option key={b} value={b}>{backendLabel(b)}</option>
            ))}
          </select>
          <SourceNote source={view.execBackend.source} />
        </div>
      </div>

      {/* ── Workspace / advanced ───────────────────────────────────── */}
      <div className="card" style={{ marginTop: 14 }}>
        <h3>Workspace &amp; data</h3>
        <p className="dim" style={{ fontSize: 12, margin: '0 0 10px' }}>
          Everything the app stores — database, workspaces, settings — lives in:
        </p>
        <code style={{ fontSize: 12 }}>{view.dataDir}</code>
        <div className="setup-actions">
          <button onClick={() => api.openDataDir().catch(() => {})}>Open folder</button>
        </div>
        <span className="field-hint">
          Advanced settings (web search, verify commands, Orca worker) are
          environment variables — see <code>apps/server/src/config.ts</code> for
          the full <code>SHOS_*</code> list.
        </span>
      </div>
    </div>
  );
}
