import { useEffect, useRef, useState } from 'react';
import { useApp } from '../store/useApp';
import { api } from '../api/client';
import type { TeamMessage, AgentHandoff } from '@shos/shared';

// Phase 3 — Team Chat: the shared room between the Founder and the AI
// workforce. Fed by founder posts, handoff notices, and Team Reporter
// summaries. The Reporter is read-only and answers on demand — no
// per-event LLM calls.

const KIND_LABEL: Record<TeamMessage['kind'], string> = {
  founder: 'You',
  reporter: 'Team Reporter',
  handoff: 'Handoff',
  event: 'Activity',
};

export default function TeamChatPage() {
  const { currentProjectId, refreshProject, setError } = useApp();
  const [messages, setMessages] = useState<TeamMessage[]>([]);
  const [handoffs, setHandoffs] = useState<AgentHandoff[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [showHandoffs, setShowHandoffs] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const load = async () => {
    if (!currentProjectId) return;
    const [msgs, hoffs] = await Promise.all([
      api.listTeamMessages(currentProjectId),
      api.listHandoffs(currentProjectId),
    ]);
    setMessages(msgs);
    setHandoffs(hoffs);
  };

  useEffect(() => { load().catch(e => setError(e.message)); }, [currentProjectId]);
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages.length]);

  const send = async () => {
    const content = draft.trim();
    if (!content || !currentProjectId || busy) return;
    setBusy(true);
    try {
      await api.postTeamMessage(currentProjectId, content, 'vi');
      setDraft('');
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const report = async () => {
    if (!currentProjectId || busy) return;
    setBusy(true);
    try {
      await api.teamReport(currentProjectId, 'vi');
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const decide = async (id: string, decision: 'accepted' | 'rejected', createTask: boolean) => {
    await api.decideHandoff(id, decision, createTask);
    await Promise.all([load(), refreshProject()]);
  };

  const pending = handoffs.filter(h => h.status === 'pending');

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
        <h1 className="page-title" style={{ margin: 0 }}>Team Chat</h1>
        <span className="dim" style={{ fontSize: 13 }}>
          Shared room — your posts, handoffs, and Team Reporter summaries.
        </span>
        <span className="grow" />
        {pending.length > 0 && (
          <button onClick={() => setShowHandoffs(v => !v)}>
            {pending.length} pending handoff{pending.length > 1 ? 's' : ''}
          </button>
        )}
        <button className="primary" onClick={report} disabled={busy}>
          {busy ? 'Working…' : '📋 Generate report'}
        </button>
      </div>

      {showHandoffs && (
        <div className="card" style={{ marginBottom: 12 }}>
          <h3 style={{ marginTop: 0 }}>Pending handoffs</h3>
          {pending.map(h => (
            <div key={h.id} style={{ borderTop: '1px solid var(--border, #333)', padding: '10px 0' }}>
              <div style={{ fontSize: 13 }}>
                <strong>{h.fromAgent} → {h.toAgent}</strong>: {h.objective}
              </div>
              {h.findings && <div className="dim" style={{ fontSize: 12, marginTop: 4 }}>{h.findings}</div>}
              {h.nextAction && <div style={{ fontSize: 12, marginTop: 4 }}>Next: {h.nextAction}</div>}
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <button className="primary" onClick={() => decide(h.id, 'accepted', true)}>Accept + create task</button>
                <button onClick={() => decide(h.id, 'accepted', false)}>Accept</button>
                <button onClick={() => decide(h.id, 'rejected', false)}>Reject</button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="card" style={{ minHeight: 420, display: 'flex', flexDirection: 'column' }}>
        <div style={{ flex: 1, overflowY: 'auto', maxHeight: 560 }}>
          {messages.length === 0 && (
            <p className="dim" style={{ fontSize: 13 }}>
              Nothing yet. Ask the Team Reporter how the team is doing, or
              generate a report — handoffs appear here as they happen.
            </p>
          )}
          {messages.map(m => (
            <div key={m.id} style={{
              margin: '8px 0', padding: '8px 12px', borderRadius: 8, fontSize: 13,
              background: m.kind === 'founder' ? 'var(--accent-dim, #1f2a44)' : 'var(--card-bg, #161b28)',
              border: `1px solid ${m.kind === 'handoff' ? 'var(--warn, #8a6d3b)' : 'var(--border, #222)'}`,
            }}>
              <div className="dim" style={{ fontSize: 11, marginBottom: 4 }}>
                {KIND_LABEL[m.kind]} · {new Date(m.createdAt).toLocaleString()}
              </div>
              <div style={{ whiteSpace: 'pre-wrap' }}>{m.content}</div>
            </div>
          ))}
          <div ref={bottomRef} />
        </div>
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <textarea
            value={draft}
            onChange={e => setDraft(e.target.value)}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
            placeholder="Ask the team anything — the Reporter answers (Enter to send)"
            disabled={busy}
            rows={2}
            style={{ flex: 1, resize: 'vertical' }}
          />
          <button className="primary" onClick={send} disabled={busy || !draft.trim()}>
            {busy ? '…' : 'Send'}
          </button>
        </div>
      </div>
    </div>
  );
}
