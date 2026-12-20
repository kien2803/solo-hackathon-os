import { useEffect } from 'react';
import { Routes, Route, NavLink, useNavigate } from 'react-router-dom';
import { useApp } from './store/useApp';
import Dashboard from './pages/Dashboard';
import TaskBoard from './pages/TaskBoard';
import AgentsPage from './pages/AgentsPage';
import WorkspacePage from './pages/WorkspacePage';
import ActivityPage from './pages/ActivityPage';
import ApprovalsPage from './pages/ApprovalsPage';
import EvidencePage from './pages/EvidencePage';
import NewProjectModal from './components/NewProjectModal';
import { useState } from 'react';

const NAV = [
  { to: '/', label: 'Dashboard', icon: '▦' },
  { to: '/tasks', label: 'Task Board', icon: '☷' },
  { to: '/agents', label: 'Agent Team', icon: '◈' },
  { to: '/workspace', label: 'Workspace', icon: '▤' },
  { to: '/evidence', label: 'Evidence', icon: '⚖' },
  { to: '/activity', label: 'Activity', icon: '◔' },
  { to: '/approvals', label: 'Approvals', icon: '✓' },
];

export default function App() {
  const { projects, currentProjectId, approvals, error, bootstrap, selectProject, setError } = useApp();
  const [showNew, setShowNew] = useState(false);
  const navigate = useNavigate();

  useEffect(() => { bootstrap(); }, []);
  const pendingApprovals = approvals.filter(a => a.status === 'pending').length;

  return (
    <div className="layout">
      <aside className="sidebar">
        <div className="brand">Solo Hackathon <span>OS</span></div>
        <nav>
          {NAV.map(n => (
            <NavLink key={n.to} to={n.to} end={n.to === '/'}
              className={({ isActive }) => isActive ? 'active' : ''}>
              <span>{n.icon}</span> {n.label}
              {n.to === '/approvals' && pendingApprovals > 0 && (
                <span className="badge needs_approval" style={{ marginLeft: 'auto' }}>{pendingApprovals}</span>
              )}
            </NavLink>
          ))}
        </nav>
        <div className="project-picker">
          <select
            value={currentProjectId ?? ''}
            onChange={e => { selectProject(e.target.value || null); navigate('/'); }}
          >
            <option value="">— select project —</option>
            {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <button className="primary" style={{ width: '100%', marginTop: 8 }}
            onClick={() => setShowNew(true)}>
            + New Project
          </button>
        </div>
      </aside>

      <main className="main">
        {error && (
          <div className="error-banner" onClick={() => setError(null)}>
            {error} — click to dismiss
          </div>
        )}
        {!currentProjectId ? (
          <div className="empty" style={{ marginTop: 120 }}>
            <h2>No project selected</h2>
            <p>Create a project to start orchestrating your agent team.</p>
            <button className="primary" onClick={() => setShowNew(true)}>+ New Project</button>
          </div>
        ) : (
          <Routes>
            <Route path="/" element={<Dashboard />} />
            <Route path="/tasks" element={<TaskBoard />} />
            <Route path="/agents" element={<AgentsPage />} />
            <Route path="/workspace" element={<WorkspacePage />} />
            <Route path="/evidence" element={<EvidencePage />} />
            <Route path="/activity" element={<ActivityPage />} />
            <Route path="/approvals" element={<ApprovalsPage />} />
          </Routes>
        )}
      </main>

      {showNew && <NewProjectModal onClose={() => setShowNew(false)} />}
    </div>
  );
}
