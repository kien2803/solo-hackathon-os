import { useEffect, useState, type ReactNode } from 'react';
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

// Single authored icon set — one stroke weight, currentColor, 18px box.
const I = (d: string) => (
  <svg width="15" height="15" viewBox="0 0 18 18" fill="none" stroke="currentColor"
    strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d.split('|').map((p, i) => <path key={i} d={p} />)}
  </svg>
);

const NAV = [
  { to: '/', label: 'Overview', icon: I('M2 2h6v6H2z|M10 2h6v6h-6z|M2 10h6v6H2z|M10 10h6v6h-6z') },
  { to: '/command', label: 'Command', icon: I('M9 15.5A6.5 6.5 0 1 0 9 2.5a6.5 6.5 0 0 0 0 13z|M9 11.5A2.5 2.5 0 1 0 9 6.5a2.5 2.5 0 0 0 0 5z') },
  { to: '/team', label: 'Team Chat', icon: I('M15 11.5a2 2 0 0 1-2 2H6l-3.5 3v-11a2 2 0 0 1 2-2H13a2 2 0 0 1 2 2z') },
  { to: '/tasks', label: 'Tasks', icon: I('M2.5 5h9|M2.5 9h9|M2.5 13h9|M14.5 4l1 1 1.8-2|M14.5 8l1 1 1.8-2|M14.5 12l1 1 1.8-2') },
  { to: '/agents', label: 'AI Team', icon: I('M6.5 7.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z|M2 15.5c0-2.5 2-4.5 4.5-4.5s4.5 2 4.5 4.5|M12 8a2 2 0 1 0 0-4|M12.5 11c2 .5 3.5 2.3 3.5 4.5') },
  { to: '/studio', label: 'Studio', icon: I('M2.5 2.5h13v13h-13z|M6.5 2.5v13|M6.5 7h9') },
  { to: '/workspace', label: 'Files', icon: I('M2.5 4.5a1 1 0 0 1 1-1h3l1.5 2h6.5a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1z') },
  { to: '/evidence', label: 'Evidence', icon: I('M9 2.5v13|M4 15.5h10|M9 5h5l-1.5 3.5a2.5 2.5 0 0 1-5 0L6 5h3') },
  { to: '/usage', label: 'Usage', icon: I('M3 15.5v-6|M7.5 15.5v-9|M12 15.5v-4|M16 15.5H2') },
  { to: '/activity', label: 'Activity', icon: I('M2 9h3l2-5 3 10 2-5h4') },
  { to: '/approvals', label: 'My Decisions', icon: I('M9 15.5A6.5 6.5 0 1 0 9 2.5a6.5 6.5 0 0 0 0 13z|M6 9.2l2 2 4-4.2') },
  { to: '/settings', label: 'Settings', icon: I('M9 11.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z|M9 2v1.8|M9 14.2V16|M2 9h1.8|M14.2 9H16|M4 4l1.3 1.3|M12.7 12.7L14 14|M14 4l-1.3 1.3|M5.3 12.7L4 14') },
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
              <span className="nav-ico">{n.icon}</span> {n.label}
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
