import { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useApp } from '../store/useApp';
import { api } from '../api/client';
import type { Conversation, ConversationMessage } from '@shos/shared';

// Phase 2 — direct Founder↔agent chat. Left rail lists the agent's
// conversations in the current project; the main pane is the thread +
// composer. Chat is reasoning-only — "Convert to task" hands the work to
// the normal run/review flow.

export default function ChatPage() {
  const { agentId } = useParams<{ agentId?: string }>();
  const navigate = useNavigate();
  const { agents, currentProjectId, refreshProject, setError } = useApp();
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ConversationMessage[]>([]);
  const [conv, setConv] = useState<Conversation | null>(null);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const agent = agents.find(a => a.id === agentId);

  const loadConversations = () => {
    if (!currentProjectId) return Promise.resolve();
    return api.listConversations(currentProjectId).then(all => {
      const mine = all.filter(c => !agentId || c.agentId === agentId);
      setConversations(mine);
      // The selection must belong to THIS agent — navigating between
      // agents used to leave a foreign conversation open.
      if (!mine.some(c => c.id === activeId)) {
        setActiveId(mine[0]?.id ?? null);
      }
    }).catch(e => setError(e.message));
  };

  useEffect(() => { loadConversations(); }, [currentProjectId, agentId]);

  useEffect(() => {
    if (!activeId) { setMessages([]); setConv(null); return; }
    // Guard against a stale response landing after the selection changed.
    const wanted = activeId;
    api.getConversation(wanted).then(r => {
      if (wanted !== activeIdRef.current) return;
      setConv(r.conversation);
      setMessages(r.messages);
    }).catch(e => setError(e.message));
  }, [activeId]);

  const activeIdRef = useRef<string | null>(null);
  activeIdRef.current = activeId;

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages.length]);

  const newChat = async () => {
    if (!currentProjectId || !agentId) return;
    try {
      const c = await api.createConversation(currentProjectId, agentId);
      setConversations(prev => [c, ...prev]);
      setActiveId(c.id);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const send = async () => {
    const content = draft.trim();
    if (!content || !activeId || sending) return;
    setSending(true);
    let ok = false;
    try {
      await api.sayToConversation(activeId, content);
      ok = true;
    } catch (e) {
      setError((e as Error).message);
    }
    // The founder message is persisted server-side even when the reply
    // failed — reload the thread either way so nothing looks lost.
    try {
      const r = await api.getConversation(activeId);
      setMessages(r.messages);
      setConv(r.conversation);
    } catch { /* thread reload is best-effort */ }
    if (ok) {
      setDraft('');
      loadConversations(); // updated_at changed — re-sort the rail
    }
    setSending(false);
  };

  const convert = async () => {
    if (!activeId) return;
    try {
      const task = await api.convertConversation(activeId);
      await refreshProject();
      navigate(`/tasks`);
      return task;
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (!agent) {
    return (
      <div>
        <h1 className="page-title">Agent chat</h1>
        <p className="page-sub">Pick an agent from the AI Team page to start a conversation.</p>
        <div className="grid cols-2">
          {agents.map(a => (
            <div className="card" key={a.id}>
              <h3 style={{ margin: 0, fontSize: 15 }}>{a.name}</h3>
              <div className="dim" style={{ fontSize: 12, margin: '4px 0 10px' }}>{a.role}</div>
              <button onClick={() => navigate(`/chat/${a.id}`)}>Open chat</button>
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 12 }}>
        <h1 className="page-title" style={{ margin: 0 }}>{agent.name}</h1>
        <span className={`badge ${agent.status}`}>{agent.status}</span>
        <span className="dim" style={{ fontSize: 13 }}>{agent.role}</span>
        <span className="grow" />
        <button onClick={newChat}>+ New chat</button>
        {conv && !conv.taskId && conv.status === 'active' && (
          <button className="primary" onClick={convert}>→ Convert to task</button>
        )}
        {conv?.taskId && <span className="badge approved">→ task created</span>}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '220px 1fr', gap: 12, alignItems: 'start' }}>
        <div>
          {conversations.map(c => (
            <button
              key={c.id}
              className={`conv-item ${c.id === activeId ? 'active' : ''}`}
              onClick={() => setActiveId(c.id)}
              style={{ display: 'block', width: '100%', textAlign: 'left', marginBottom: 6 }}
            >
              <div style={{ fontSize: 13 }}>{c.title}</div>
              <div className="dim" style={{ fontSize: 11 }}>
                {new Date(c.updatedAt).toLocaleString()}
                {c.status === 'archived' ? ' · archived' : ''}
              </div>
            </button>
          ))}
          {conversations.length === 0 && (
            <div className="card"><p className="dim" style={{ fontSize: 13, margin: 0 }}>
              No conversations yet — start a new chat.
            </p></div>
          )}
        </div>

        <div className="card" style={{ minHeight: 420, display: 'flex', flexDirection: 'column' }}>
          {!conv && (
            <p className="dim" style={{ margin: 'auto' }}>Select a conversation or start a new chat.</p>
          )}
          {conv && (
            <>
              <div style={{ flex: 1, overflowY: 'auto', maxHeight: 520 }}>
                {messages.length === 0 && (
                  <p className="dim" style={{ fontSize: 13 }}>
                    Say something to {agent.name}. Chat is conversational — convert
                    to a task when you want real deliverables.
                  </p>
                )}
                {messages.map(m => (
                  <div key={m.id} style={{
                    margin: '8px 0', padding: '8px 12px', borderRadius: 8, fontSize: 13,
                    background: m.role === 'founder' ? 'var(--accent-dim, #1f2a44)' : m.role === 'system' ? 'transparent' : 'var(--card-bg, #161b28)',
                    border: m.role === 'system' ? '1px dashed var(--border, #333)' : '1px solid var(--border, #222)',
                    opacity: m.role === 'system' ? 0.8 : 1,
                  }}>
                    <div className="dim" style={{ fontSize: 11, marginBottom: 4 }}>
                      {m.role === 'founder' ? 'You' : m.role === 'agent' ? agent.name : 'system'}
                      {m.provider ? ` · ${m.provider}` : ''}
                      {m.usage ? ` · ${m.usage.totalTokens} tok` : ''}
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
                  placeholder={conv.status === 'active' ? `Message ${agent.name}… (Enter to send)` : 'Conversation archived'}
                  disabled={conv.status !== 'active' || sending}
                  rows={2}
                  style={{ flex: 1, resize: 'vertical' }}
                />
                <button className="primary" onClick={send} disabled={sending || !draft.trim() || conv.status !== 'active'}>
                  {sending ? 'Sending…' : 'Send'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
