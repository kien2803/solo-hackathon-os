import { useEffect, useRef, useState } from 'react';
import { useApp } from '../store/useApp';
import { api } from '../api/client';
import type { Agent, AgentHandoff, TeamMessage } from '@shos/shared';
import { friendlyError } from '../labels';

// Team room as a group messenger: agents are room members who can hold
// a discussion with each other in plain language (Start a discussion),
// the Founder posts and the Reporter answers in place, handoffs and
// notable events arrive as centered notices.

const AVATAR_HUES = [210, 150, 280, 20, 340, 180, 95, 260, 45, 310];

function hueOf(name: string): number {
  let h = 0;
  for (const ch of name) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return AVATAR_HUES[h % AVATAR_HUES.length];
}

function initialsOf(name: string): string {
  return name.split(/\s+/).map(w => w[0]).join('').slice(0, 2).toUpperCase();
}

function Avatar({ name, hue }: { name: string; hue: number }) {
  return (
    <span className="avatar" style={{ background: `hsl(${hue} 55% 38%)` }}>
      {initialsOf(name)}
    </span>
  );
}

// Humanized timestamps — messenger convention: relative for recent
// messages, clock time for today, date for older.
function timeAgo(iso: string): string {
  const then = new Date(iso).getTime();
  const diffSec = Math.max(0, Math.floor((Date.now() - then) / 1000));
  if (diffSec < 45) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days}d ago`;
  return new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function Bubble({ m }: { m: TeamMessage }) {
  const abs = new Date(m.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
  const time = <span title={abs}>{timeAgo(m.createdAt)}</span>;
  if (m.kind === 'handoff' || m.kind === 'event') {
    return <div className="chat-notice">{m.kind === 'handoff' ? '⇄ ' : ''}{m.content}</div>;
  }
  if (m.kind === 'founder') {
    return (
      <div className="bubble-row me">
        <div className="bubble mine">
          <div className="bubble-meta">You · {time}</div>
          <div className="bubble-text">{m.content}</div>
        </div>
      </div>
    );
  }
  const name = m.kind === 'reporter' ? 'Team Reporter' : m.actor;
  const hue = m.kind === 'reporter' ? 190 : hueOf(m.actor);
  return (
    <div className="bubble-row">
      <Avatar name={name} hue={hue} />
      <div className={`bubble ${m.kind === 'reporter' ? 'reporter' : ''}`}>
        <div className="bubble-meta" style={{ color: `hsl(${hue} 70% 65%)` }}>
          {name} · {time}
        </div>
        <div className="bubble-text">{m.content}</div>
      </div>
    </div>
  );
}

export default function TeamChatPage() {
  const { currentProjectId, refreshProject, setError } = useApp();
  const [messages, setMessages] = useState<TeamMessage[]>([]);
  const [handoffs, setHandoffs] = useState<AgentHandoff[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [showHandoffs, setShowHandoffs] = useState(false);
  const [showDiscuss, setShowDiscuss] = useState(false);
  const [topic, setTopic] = useState('');
  const [rounds, setRounds] = useState(1);
  const [discussing, setDiscussing] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const load = async () => {
    if (!currentProjectId) return;
    const [msgs, hoffs, ags] = await Promise.all([
      api.listTeamMessages(currentProjectId),
      api.listHandoffs(currentProjectId),
      api.listAgents(),
    ]);
    setMessages(msgs);
    setHandoffs(hoffs);
    setAgents(ags);
  };

  useEffect(() => { load().catch(e => setError(e.message)); }, [currentProjectId]);
  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages.length]);

  // While a discussion is generating, poll the room so new member
  // messages stream in live; stop when the room goes quiet again.
  useEffect(() => {
    if (!discussing) return;
    pollRef.current = setInterval(async () => {
      try {
        const st = await api.teamDiscussStatus(currentProjectId!);
        await load();
        if (!st.running) setDiscussing(false);
      } catch { setDiscussing(false); }
    }, 1500);
    return () => { if (pollRef.current) clearInterval(pollRef.current); };
  }, [discussing, currentProjectId]);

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

  const startDiscussion = async () => {
    if (!currentProjectId || busy) return;
    setBusy(true);
    try {
      await api.startTeamDiscuss(currentProjectId, {
        topic: topic.trim() || undefined, rounds, language: 'vi',
      });
      setDiscussing(true);
      setShowDiscuss(false);
      await load();
    } catch (e) {
      setError(friendlyError(e));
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
      <div className="chat-header">
        <h1 className="page-title" style={{ margin: 0 }}>Team Chat</h1>
        <span className="dim" style={{ fontSize: 13 }}>
          Group room — the team discusses, you watch and jump in anytime.
        </span>
        <span className="grow" />
        {pending.length > 0 && (
          <button className="ghost" onClick={() => setShowHandoffs(v => !v)}>
            {pending.length} pending handoff{pending.length > 1 ? 's' : ''}
          </button>
        )}
        <button className="ghost" disabled={busy} onClick={async () => {
          if (!currentProjectId || busy) return;
          setBusy(true);
          try { await api.teamReport(currentProjectId, 'vi'); await load(); }
          catch (e) { setError(friendlyError(e)); }
          finally { setBusy(false); }
        }}>📋 Report</button>
        <button className="primary" disabled={busy || discussing}
          onClick={() => setShowDiscuss(v => !v)}>
          {discussing ? 'Discussion running…' : '💬 Start a discussion'}
        </button>
      </div>

      {showDiscuss && (
        <div className="card discuss-bar">
          <label className="dim">topic</label>
          <input value={topic} style={{ flex: 1 }}
            placeholder="e.g. Is the MVP plan realistic for one week?"
            onChange={e => setTopic(e.target.value)} />
          <label className="dim">rounds</label>
          <select value={rounds} onChange={e => setRounds(Number(e.target.value))}>
            {[1, 2, 3].map(n => <option key={n} value={n}>{n}</option>)}
          </select>
          <button className="primary" onClick={startDiscussion} disabled={busy}>
            {busy ? 'Starting…' : 'Go'}
          </button>
          <span className="dim" style={{ fontSize: 12 }}>
            Each member says one short thing per round, reacting to the others.
          </span>
        </div>
      )}

      {showHandoffs && (
        <div className="card" style={{ marginBottom: 12 }}>
          <h3 style={{ marginTop: 0 }}>Pending handoffs</h3>
          {pending.map(h => (
            <div key={h.id} style={{ borderTop: '1px solid var(--border)', padding: '10px 0' }}>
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

      <div className="chat-layout">
        <aside className="card member-panel">
          <div className="eyebrow" style={{ marginBottom: 10 }}>MEMBERS</div>
          {agents.map(a => (
            <div className="member-row" key={a.id}>
              <div className="member-avatar">
                <Avatar name={a.name} hue={hueOf(a.name)} />
                <span className={`status-dot ${a.status}`} />
              </div>
              <div>
                <div className="member-name">{a.name}</div>
                <div className="member-role">{a.role}</div>
              </div>
            </div>
          ))}
          <div className="member-row">
            <div className="member-avatar">
              <Avatar name="Team Reporter" hue={190} />
              <span className="status-dot idle" />
            </div>
            <div>
              <div className="member-name">Team Reporter</div>
              <div className="member-role">read-only summary</div>
            </div>
          </div>
        </aside>

        <div className="card chat-panel">
          <div className="chat-stream">
            {messages.length === 0 && (
              <p className="dim" style={{ fontSize: 13, textAlign: 'center', marginTop: 60 }}>
                The room is quiet. Start a discussion to hear the team talk it
                through — or ask a question below.
              </p>
            )}
            {messages.map(m => <Bubble key={m.id} m={m} />)}
            {discussing && <div className="chat-notice typing">the team is talking…</div>}
            <div ref={bottomRef} />
          </div>
          <div className="composer">
            <textarea
              value={draft}
              onChange={e => setDraft(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }}
              placeholder="Say something to the team — the Reporter answers (Enter to send)"
              disabled={busy}
              rows={2}
            />
            <button className="primary" onClick={send} disabled={busy || !draft.trim()}>
              {busy ? '…' : 'Send'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
