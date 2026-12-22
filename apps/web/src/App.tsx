import { useEffect, useState } from 'react';
import { Routes, Route, NavLink, useNavigate, useLocation, Link } from 'react-router-dom';
import { useApp } from './store/useApp';
import { api } from './api/client';
import type { ProviderInfo } from '@shos/shared';
import Dashboard from './pages/Dashboard';
import TaskBoard from './pages/TaskBoard';
import AgentsPage from './pages/AgentsPage';
import WorkspacePage from './pages/WorkspacePage';
import ActivityPage from './pages/ActivityPage';
import ApprovalsPage from './pages/ApprovalsPage';
import EvidencePage from './pages/EvidencePage';
import CommandCenter from './pages/CommandCenter';
import ChatPage from './pages/ChatPage';
import TeamChatPage from './pages/TeamChatPage';
import UsagePage from './pages/UsagePage';
import StudioPage from './pages/StudioPage';
import SettingsPage from './pages/SettingsPage';
import NewProjectModal from './components/NewProjectModal';
import SetupGuide from './components/SetupGuide';
import { setTerminology, useTerminology } from './labels';

const NAV = [
  { to: '/', label: 'Overview', icon: '▦' },
  { to: '/command', label: 'Command', icon: '◎' },
  { to: '/team', label: 'Team Chat', icon: '◫' },
  { to: '/tasks', label: 'Tasks', icon: '☷' },
  { to: '/agents', label: 'AI Team', icon: '◈' },
  { to: '/studio', label: 'Studio', icon: '⧉' },
  { to: '/workspace', label: 'Files', icon: '▤' },
  { to: '/evidence', label: 'Evidence', icon: '⚖' },
  { to: '/usage', label: 'Usage', icon: '◍' },
  { to: '/activity', label: 'Activity', icon: '◔' },
  { to: '/approvals', label: 'My Decisions', icon: '✓' },
  { to: '/settings', label: 'Settings', icon: '⚙' },
];

export default function App() {
  const {
    projects, currentProjectId, approvals, error, bootstrap, selectProject,
    setError, guideDismissed, setGuideDismissed,
  } = useApp();
  const [showNew, setShowNew] = useState(false);
  const [provider, setProvider] = useState<ProviderInfo | null>(null);
  const terminology = useTerminology(); // subscribes — switching re-renders every label
  const navigate = useNavigate();
  const location = useLocation();

  useEffect(() => { bootstrap(); }, []);
  useEffect(() => { api.providerInfo().then(setProvider).catch(() => {}); }, []);
  const pendingApprovals = approvals.filter(a => a.status === 'pending').length;
  // Persistent Demo banner on every page except Overview — the Dashboard
  // already carries a fuller notice with a setup link.
  const demoBanner = provider?.demo && currentProjectId && location.pathname !== '/';

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">Solo <span>Hackathon OS</span><small>Build with your AI team</small></div>
        <nav aria-label="Main navigation">
          {NAV.map(n => (
            <NavLink key={n.to} to={n.to} end={n.to === '/'} className={({ isActive }) => isActive ? 'active' : ''}>
              <span aria-hidden="true">{n.icon}</span> {n.label}
              {n.to === '/approvals' && pendingApprovals > 0 && <span className="badge needs_approval nav-count">{pendingApprovals}</span>}
            </NavLink>
          ))}
        </nav>
        <div className="project-picker">
          <label htmlFor="project-select">Current project</label>
          <select id="project-select" value={currentProjectId ?? ''} onChange={e => { selectProject(e.target.value || null); navigate('/'); }}>
            <option value="">— select project —</option>
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <button className="primary" style={{ width: '100%', marginTop: 8 }} onClick={() => setShowNew(true)}>+ New project</button>
          <button
            className="setup-guide-link"
            onClick={() => currentProjectId ? navigate('/setup') : setGuideDismissed(false)}
          >
            Setup guide
          </button>
          <div className="term-toggle" role="group" aria-label="Terminology"
            title="Plain: founder terms. Technical: domain terms as the API speaks them.">
            <button className={terminology === 'plain' ? 'active' : ''}
              onClick={() => setTerminology('plain')}>Plain</button>
            <button className={terminology === 'technical' ? 'active' : ''}
              onClick={() => setTerminology('technical')}>Technical</button>
          </div>
        </div>
      </aside>

      <main className="main">
        {demoBanner && (
          <div className="demo-notice" role="status">
            <b>Demo Mode.</b> Output on this page is labelled sample data — no real AI work or credits are involved. <Link to="/settings">Set up a real provider →</Link>
          </div>
        )}
        {error && <div className="error-banner" role="alert"><span>{error}</span><button onClick={() => setError(null)}>Dismiss</button></div>}
        {!currentProjectId ? (
          guideDismissed ? (
            <div className="welcome-empty">
              <div className="eyebrow">YOUR PROJECT WORKSPACE</div>
              <h1>Turn an idea into a working product.</h1>
              <p>Create a project, describe what you want to achieve, and let your AI team prepare the first steps. You stay in control of every important decision.</p>
              <button className="primary" onClick={() => setShowNew(true)}>Create your first project</button>
              <div className="welcome-steps"><span>1. Define the goal</span><span>2. Start the guided workflow</span><span>3. Review the AI team's work</span></div>
              <button className="setup-guide-link" onClick={() => setGuideDismissed(false)}>Show setup guide</button>
            </div>
          ) : (
            <div>
              <SetupGuide onNewProject={() => setShowNew(true)} />
              <div className="setup-skip">
                <button className="setup-guide-link" onClick={() => setGuideDismissed(true)}>Skip setup — I know my way around</button>
              </div>
            </div>
          )
        ) : (
          <Routes>
            <Route path="/setup" element={<SetupGuide onNewProject={() => setShowNew(true)} />} />
            <Route path="/" element={<Dashboard />} />
            <Route path="/command" element={<CommandCenter />} />
            <Route path="/tasks" element={<TaskBoard />} />
            <Route path="/agents" element={<AgentsPage />} />
            <Route path="/chat/:agentId?" element={<ChatPage />} />
            <Route path="/team" element={<TeamChatPage />} />
            <Route path="/studio" element={<StudioPage />} />
            <Route path="/workspace" element={<WorkspacePage />} />
            <Route path="/evidence" element={<EvidencePage />} />
            <Route path="/activity" element={<ActivityPage />} />
            <Route path="/usage" element={<UsagePage />} />
            <Route path="/approvals" element={<ApprovalsPage />} />
            <Route path="/settings" element={<SettingsPage />} />
          </Routes>
        )}
      </main>

      {showNew && <NewProjectModal onClose={() => setShowNew(false)} />}
    </div>
  );
}
