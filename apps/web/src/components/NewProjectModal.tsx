import { useState } from 'react';
import { useApp } from '../store/useApp';
import { ApiError } from '../api/client';

export default function NewProjectModal({ onClose }: { onClose: () => void }) {
  const createProject = useApp(s => s.createProject);
  const [name, setName] = useState('');
  const [goal, setGoal] = useState('');
  const [description, setDescription] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    if (!name.trim()) { setErr('Name is required'); return; }
    setBusy(true);
    try {
      await createProject({ name, goal, description });
      onClose();
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal" onClick={e => e.stopPropagation()}>
        <h2>New Project</h2>
        {err && <div className="error-banner">{err}</div>}
        <div className="field">
          <label>Name *</label>
          <input autoFocus value={name} onChange={e => setName(e.target.value)}
            placeholder="e.g. VNPT AI Hackathon — Entry" />
        </div>
        <div className="field">
          <label>Goal</label>
          <input value={goal} onChange={e => setGoal(e.target.value)}
            placeholder="What does success look like?" />
        </div>
        <div className="field">
          <label>Description</label>
          <textarea value={description} onChange={e => setDescription(e.target.value)} />
        </div>
        <div className="modal-actions">
          <button onClick={onClose}>Cancel</button>
          <button className="primary" onClick={submit} disabled={busy}>Create</button>
        </div>
      </div>
    </div>
  );
}
