import { useEffect, useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import { useApp } from '../store/useApp';
import { api } from '../api/client';
import type { ProviderCheckResult, ProviderInfo } from '@shos/shared';

// One status row in the setup checklist. Status labels are deliberately
// plain language — no API names, no state-machine vocabulary.
function Step({ n, title, label, cls, done, children }: {
  n: number;
  title: string;
  label: string;
  cls: string;
  done?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="setup-step">
      <span className={`stage-number ${done ? 'done' : ''}`}>{done ? '✓' : n}</span>
      <div className="setup-step-body">
        <div className="setup-step-head">
          <h3>{title}</h3>
          <span className={`badge ${cls}`}>{label}</span>
        </div>
        {children}
      </div>
    </div>
  );
}

export default function SetupGuide({ onNewProject }: { onNewProject: () => void }) {
  const { projects, currentProjectId, tasks, selectProject } = useApp();
  const navigate = useNavigate();

  const [apiUp, setApiUp] = useState<boolean | null>(null);
  const [provider, setProvider] = useState<ProviderInfo | null>(null);
  const [check, setCheck] = useState<ProviderCheckResult | null>(null);
  const [testing, setTesting] = useState(false);

  const checkApi = async () => {
    setApiUp(null);
    try {
      await api.health();
      setApiUp(true);
      // Provider info lives on the same server — when it comes back, the
      // previous fetch failed too, so refresh it here or step 2 stays stale.
      api.providerInfo().then(setProvider).catch(() => setProvider(null));
    } catch {
      setApiUp(false);
      setProvider(null);
    }
  };

  useEffect(() => {
    checkApi();
  }, []);

  const runCheck = async () => {
    setTesting(true);
    setCheck(null);
    try {
      setCheck(await api.testProvider());
    } catch (e) {
      setCheck({
        ok: false, demo: false, provider: provider?.name ?? 'unknown',
        model: provider?.model ?? null, latencyMs: null,
        message: (e as Error).message || 'The connection test could not be sent.',
      });
    } finally {
      setTesting(false);
    }
  };

  const hasProject = projects.length > 0;
  const hasWorkflow = tasks.some(t => t.description.includes('[dreamer:'));
  const currentProject = projects.find(p => p.id === currentProjectId) ?? projects[0] ?? null;

  const goToOverview = async () => {
    if (!currentProjectId && currentProject) await selectProject(currentProject.id);
    navigate('/');
  };

  // Step badge + done state, computed once for clarity.
  const s1 =
    apiUp === null ? { label: 'checking…', cls: 'pending', done: false }
    : apiUp ? { label: 'CONNECTED', cls: 'approved', done: true }
    : { label: 'NOT CONNECTED', cls: 'error', done: false };

  const s2 =
    !provider ? { label: apiUp === false ? 'NOT CONNECTED' : 'checking…', cls: apiUp === false ? 'error' : 'pending', done: false }
    : provider.demo ? { label: 'DEMO MODE', cls: 'demo', done: true }
    : check ? (check.ok ? { label: 'CONNECTED', cls: 'approved', done: true } : { label: 'NOT CONNECTED', cls: 'error', done: false })
    : { label: 'not tested', cls: 'pending', done: false };

  const s3 = hasProject
    ? { label: 'COMPLETED', cls: 'approved', done: true }
    : { label: 'NOT CONFIGURED', cls: 'pending', done: false };

  const s4 =
    hasWorkflow ? { label: 'COMPLETED', cls: 'approved', done: true }
    : hasProject ? { label: 'ready', cls: 'in_progress', done: false }
    : { label: 'waiting on step 3', cls: 'pending', done: false };

  return (
    <div className="setup-guide">
      <div className="eyebrow">FIRST-TIME SETUP</div>
      <h1 className="page-title">Get your AI team working</h1>
      <p className="page-sub">
        Four steps: check the app, connect your AI provider, create a project,
        then start the guided workflow. You approve every important decision —
        the team never runs anything on its own.
      </p>

      {/* Step 1 — the app itself */}
      <Step n={1} title="The app is reachable" label={s1.label} cls={s1.cls} done={s1.done}>
        {apiUp === false ? (
          <p>
            The app could not reach its server. Start it with{' '}
            <code>npm run dev:server</code> in the project folder, then press{' '}
            <button onClick={checkApi}>Try again</button>. Your data is safe —
            this only means the server is off.
          </p>
        ) : (
          <p>The application server answered. Everything else happens on this machine.</p>
        )}
      </Step>

      {/* Step 2 — the AI provider */}
      <Step n={2} title="Your AI provider" label={s2.label} cls={s2.cls} done={s2.done}>
        {provider?.demo ? (
          <div>
            <p>
              <b>Demo Mode is on.</b> The team produces clearly labelled sample
              output — fine for exploring, not real AI analysis. To use a real
              model, open <Link to="/settings">Settings</Link> and paste your
              provider's Base URL, API key and model — it takes effect
              immediately, no restart needed.
            </p>
            <p className="dim">Keys are stored encrypted on this machine — the browser never sees them again.</p>
          </div>
        ) : provider ? (
          <p>
            Provider: <b>{provider.name}</b>
            {provider.model && <> · model: <b>{provider.model}</b></>}
          </p>
        ) : (
          <p>{apiUp === false ? 'Fix step 1 first — the provider check needs the server.' : 'Checking provider configuration…'}</p>
        )}
        {provider && !provider.demo && (
          <div className="setup-actions">
            <button onClick={runCheck} disabled={testing}>
              {testing ? 'Testing…' : 'Test connection'}
            </button>
            {check && (
              <span className="dim">
                {check.message}
                {check.latencyMs !== null && ` · ${check.latencyMs} ms`}
              </span>
            )}
          </div>
        )}
        {provider && !provider.demo && !check && (
          <p className="dim">
            The test sends one simple request — it confirms the provider
            answers, not every agent capability.
          </p>
        )}
      </Step>

      {/* Step 3 — first project */}
      <Step n={3} title="Create your first project" label={s3.label} cls={s3.cls} done={s3.done}>
        {hasProject ? (
          <p>
            {projects.length} project(s) ready
            {currentProject && <> — working on <b>{currentProject.name}</b></>}.
          </p>
        ) : (
          <div>
            <p>A project needs a name and one sentence about what you want to achieve.</p>
            <button className="primary" onClick={onNewProject}>Create your first project</button>
          </div>
        )}
      </Step>

      {/* Step 4 — start the team */}
      <Step n={4} title="Start the guided workflow" label={s4.label} cls={s4.cls} done={s4.done}>
        {hasWorkflow ? (
          <p>
            The five-stage workflow is set up. The Overview shows each stage
            and what the team is waiting for.
          </p>
        ) : hasProject ? (
          <div>
            <p>
              On the Overview page, press <b>Start Dreamer workflow</b>. The
              team prepares five stages — you review and approve each one.
            </p>
            <button className="primary" onClick={goToOverview}>Go to Overview</button>
          </div>
        ) : (
          <p>Create a project first (step 3) — the workflow runs inside it.</p>
        )}
      </Step>
    </div>
  );
}
