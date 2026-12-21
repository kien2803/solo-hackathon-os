import { useState } from 'react';
import { useApp } from '../store/useApp';
import { ApiError } from '../api/client';
import { friendlyError } from '../labels';

export default function NewProjectModal({ onClose }: { onClose: () => void }) {
  const createProject = useApp(s => s.createProject);
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [description, setDescription] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!name.trim()) { setErr('Add a project name.'); return; }
    if (!goal.trim()) { setErr('Describe the result you want the project to achieve.'); return; }
    setBusy(true); setErr('');
    try {
      await createProject({ name: name.trim(), goal: goal.trim(), description: description.trim() });
      onClose();
    } catch (e) {
      setErr(friendlyError(e));
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-labelledby="new-project-title" onClick={e => e.stopPropagation()}>
        <div className="eyebrow">GET STARTED</div>
        <h2 id="new-project-title">Create a project</h2>
        <p className="modal-intro">Give your AI team enough context to understand what you are trying to build. You can refine the details later.</p>
        {err && <div className="error-banner" role="alert">{err}</div>}
        <div className="field">
          <label htmlFor="project-name">Project name *</label>
          <input id="project-name" autoFocus value={name} onChange={e => setName(e.target.value)} placeholder="e.g. Base — AI Hackathon Entry" />
        </div>
        <div className="field">
          <label htmlFor="project-goal">What do you want to achieve? *</label>
          <textarea id="project-goal" value={goal} onChange={e => setGoal(e.target.value)} placeholder="e.g. Help small businesses understand tender requirements and prepare complete application checklists." />
          <span className="field-hint">Describe the user, their problem and the outcome you want. A rough sentence is enough to start.</span>
        </div>
        <div className="field">
          <label htmlFor="project-description">Extra context (optional)</label>
          <textarea id="project-description" value={description} onChange={e => setDescription(e.target.value)} placeholder="Constraints, target users, competition track, APIs or deadlines…" />
        </div>
        <div className="modal-actions">
          <button onClick={onClose} disabled={busy}>Cancel</button>
          <button className="primary" onClick={submit} disabled={busy || !name.trim() || !goal.trim()}>{busy ? 'Creating…' : 'Create project'}</button>
        </div>
      </div>
    </div>
  );
}
