import { useState } from 'react';
import { useApp } from '../store/useApp';

export default function ActivityPage() {
  const { events } = useApp();
  const [filter, setFilter] = useState('');
  const filtered = events.filter(e =>
    !filter || e.type.includes(filter) || e.message.toLowerCase().includes(filter.toLowerCase()));

  return (
    <div>
      <h1 className="page-title">Agent Activity</h1>
      <p className="page-sub">
        Append-only audit log — every mutation in the system is traced here.
      </p>
      <div className="toolbar">
        <input placeholder="filter by type or message…" value={filter}
          onChange={e => setFilter(e.target.value)} style={{ width: 320 }} />
        <span className="dim">{filtered.length} events</span>
      </div>
      <div className="card">
        <div className="timeline">
          {filtered.map(ev => (
            <div className="tl-item" key={ev.id}>
              {ev.message}
              <div className="tl-meta">
                {ev.actor} · <span className="badge">{ev.type}</span> ·{' '}
                {new Date(ev.createdAt).toLocaleString()}
                {ev.taskId && <> · task <span className="mono">{ev.taskId.slice(0, 14)}…</span></>}
              </div>
            </div>
          ))}
        </div>
        {filtered.length === 0 && <div className="empty">No events.</div>}
      </div>
    </div>
  );
}
