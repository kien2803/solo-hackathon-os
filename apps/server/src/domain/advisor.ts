import { newId, isReadyTask } from '@shos/shared';
import type {
  Advisory, Agent, AgentRun, AgentTask, ApprovalRequest, ExecutionSession,
} from '@shos/shared';
import type { EventLog } from './event-log.js';
import type { TeamBoard } from '../team/board.js';

// AdvisorService — R4 autonomous operations. A deterministic scan over
// live project state that detects anomalies and idle-but-ready work, then
// reports them to the Founder. It NEVER acts: every advisory carries a
// suggestedAction the human may take (collect, retry, review) — approval
// authority stays exactly where it was.
//
// Detection is deliberately deterministic (thresholds over real state),
// not an LLM call — an advisory that hallucinated a problem would burn
// the Founder's trust and attention for nothing.

const STALLED_SESSION_MS = 20 * 60_000; // dispatched/running > 20min is suspicious
const MAX_FAILED_RUNS = 3; // mirrors engine.ts retry cap

export interface AdvisorDeps {
  tasks: { list(projectId: string): AgentTask[] };
  runs: { listForProject(projectId: string): AgentRun[]; listForTask(taskId: string): AgentRun[] };
  executions: { list(projectId: string): ExecutionSession[] };
  approvals: { list(projectId: string): ApprovalRequest[] };
  agents: { list(): Agent[] };
}

export class AdvisorService {
  constructor(
    private deps: AdvisorDeps,
    private board: TeamBoard,
    private events: EventLog,
  ) {}

  /** Compute the current advisories — pure read, no side effects. */
  scan(projectId: string): Advisory[] {
    const tasks = this.deps.tasks.list(projectId);
    const sessions = this.deps.executions.list(projectId);
    const approvals = this.deps.approvals.list(projectId);
    const agents = this.deps.agents.list();
    const out: Advisory[] = [];
    const push = (a: Omit<Advisory, 'id'>) => out.push({ id: newId('adv'), ...a });

    const byId = new Map(tasks.map(t => [t.id, t]));
    const nowMs = Date.now();

    // ── failed tasks: distinguish retryable from exhausted ──────────────
    for (const t of tasks.filter(t => t.status === 'failed')) {
      const fails = this.deps.runs.listForTask(t.id)
        .filter(r => r.status === 'failed' || r.status === 'timeout').length;
      if (fails >= MAX_FAILED_RUNS) {
        push({
          severity: 'critical', kind: 'retry_exhausted',
          title: `"${t.title}" exhausted ${fails} retries`,
          detail: `Task ${t.id} failed ${fails} times — the engine will not retry it again. The failure needs diagnosis, not another attempt.`,
          refs: { taskId: t.id, agentId: t.assignedAgent },
          suggestedAction: 'Escalate the failed run to the Debugger (Open tasks → escalate) or investigate it yourself in Studio.',
        });
      } else {
        push({
          severity: 'warning', kind: 'failed_task',
          title: `"${t.title}" failed${fails ? ` (${fails}/${MAX_FAILED_RUNS} retries used)` : ''}`,
          detail: `Task ${t.id} is in 'failed' state. Check Studio for the run error before retrying.`,
          refs: { taskId: t.id, agentId: t.assignedAgent },
          suggestedAction: 'Inspect the failure in Studio, then retry the task or escalate it to the Debugger.',
        });
      }
    }

    // ── execution sessions ──────────────────────────────────────────────
    for (const s of sessions) {
      if (s.status === 'failed') {
        push({
          severity: 'warning', kind: 'failed_session',
          title: `Session ${s.id.slice(0, 12)}… failed`,
          detail: s.remoteStatusDetail
            ? `Backend reported: ${s.remoteStatusDetail}`
            : 'The session failed; no remote detail was captured.',
          refs: { sessionId: s.id, taskId: s.taskId ?? undefined },
          suggestedAction: s.remoteStatusDetail.includes('quota')
            ? 'This is an environment/quota failure — restore quota or switch backend, then retry the task.'
            : 'Open the session in Studio to see the failure, then retry the task when resolved.',
        });
      } else if (s.status === 'awaiting_collection') {
        push({
          severity: 'info', kind: 'uncollected_session',
          title: `Session ${s.id.slice(0, 12)}… has a result waiting`,
          detail: 'The worker finished — its result has not been collected into artifacts yet.',
          refs: { sessionId: s.id, taskId: s.taskId ?? undefined },
          suggestedAction: 'Collect the session in Studio or Command Center, then review the imported result.',
        });
      } else if (s.remotePending) {
        push({
          severity: 'critical', kind: 'remote_pending',
          title: `Session ${s.id.slice(0, 12)}… may still be running remotely`,
          detail: 'Cancelled locally, but the backend never confirmed the worker stopped — it may still be accruing spend.',
          refs: { sessionId: s.id, taskId: s.taskId ?? undefined },
          suggestedAction: 'Refresh the session in Studio — it keeps polling until the backend reports a terminal state.',
        });
      } else if (s.status === 'dispatched' || s.status === 'running') {
        const age = nowMs - new Date(s.updatedAt).getTime();
        if (age > STALLED_SESSION_MS) {
          push({
            severity: 'warning', kind: 'stalled_session',
            title: `Session ${s.id.slice(0, 12)}… looks stalled`,
            detail: `${s.status} for ${Math.round(age / 60_000)} minutes without an update.`,
            refs: { sessionId: s.id, taskId: s.taskId ?? undefined },
            suggestedAction: 'Refresh the session in Studio; if the backend died, cancel and retry the task.',
          });
        }
      }
    }

    // ── approvals blocking the pipeline ─────────────────────────────────
    const pending = approvals.filter(a => a.status === 'pending');
    if (pending.length > 0) {
      push({
        severity: 'warning', kind: 'pending_approval',
        title: `${pending.length} decision(s) waiting on you`,
        detail: pending.slice(0, 3).map(a => `• ${a.title}`).join('\n')
          + (pending.length > 3 ? `\n…and ${pending.length - 3} more` : ''),
        refs: { approvalId: pending[0].id },
        suggestedAction: 'Open My Decisions — the team cannot proceed past these gates.',
      });
    }

    // ── ready work nobody is running ────────────────────────────────────
    // Same eligibility rule as run-next: excludes human/system assignees
    // and paused agents (those get their own advisory below).
    const paused = new Set(agents.filter(a => a.status === 'paused').map(a => a.id));
    const runningTasks = new Set(
      this.deps.runs.listForProject(projectId)
        .filter(r => r.status === 'running').map(r => r.taskId));
    const ready = tasks.filter(t =>
      isReadyTask(t, byId, id => paused.has(id)) && !runningTasks.has(t.id));
    if (ready.length > 0) {
      push({
        severity: 'info', kind: 'ready_task',
        title: `${ready.length} task(s) ready to run`,
        detail: ready.slice(0, 4).map(t => `• ${t.title} → ${t.assignedAgent}`).join('\n'),
        refs: { taskId: ready[0].id },
        suggestedAction: 'Run next task from Command Center — dependencies are satisfied.',
      });
    }

    // ── paused agents holding queued work ───────────────────────────────
    for (const t of tasks.filter(t =>
      t.status === 'pending' && paused.has(t.assignedAgent))) {
      push({
        severity: 'info', kind: 'paused_agent',
        title: `${t.assignedAgent} is paused with pending work`,
        detail: `"${t.title}" cannot run until the agent is resumed.`,
        refs: { taskId: t.id, agentId: t.assignedAgent },
        suggestedAction: 'Resume the agent in Team → Agents, or reassign the task.',
      });
    }

    const order = { critical: 0, warning: 1, info: 2 };
    return out.sort((a, b) => order[a.severity] - order[b.severity]);
  }

  /** Broadcast the current advisories to the team board — the agent's
   *  voice reporting anomalies to the room. Idempotent-ish: skips the
   *  post when nothing changed since the last broadcast of the same
   *  advisory set. */
  broadcast(projectId: string, actor = 'agent:orchestrator'): {
    advisories: Advisory[]; posted: boolean;
  } {
    const advisories = this.scan(projectId);
    if (advisories.length === 0) return { advisories, posted: false };

    const fingerprint = advisories
      .map(a => `${a.kind}:${a.refs.taskId ?? a.refs.sessionId ?? a.refs.approvalId ?? a.refs.agentId ?? ''}`)
      .sort().join('|');
    const recent = this.board.list(projectId, 50);
    const last = recent.filter(m => m.refs.eventType === 'advisor.broadcast').at(-1);
    if (last && last.refs.eventType === 'advisor.broadcast'
      && last.content.includes(fingerprint)) {
      return { advisories, posted: false };
    }

    const lines = advisories.map(a =>
      `${a.severity === 'critical' ? '🔴' : a.severity === 'warning' ? '🟡' : '⚪'} ${a.title} → ${a.suggestedAction}`);
    this.board.post(projectId, 'agent', actor,
      `📡 Advisor scan — ${advisories.length} item(s) need attention [${fingerprint}]\n` +
      lines.join('\n'),
      { eventType: 'advisor.broadcast' });
    this.events.append(projectId, 'advisor.broadcast', actor,
      `Advisor broadcast ${advisories.length} advisory item(s)`,
      { data: { kinds: advisories.map(a => a.kind) } });
    return { advisories, posted: true };
  }
}
