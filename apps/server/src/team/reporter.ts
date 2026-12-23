import type { TeamMessage } from '@shos/shared';
import type { EventLog } from '../domain/event-log.js';
import type { AgentRegistry } from '../domain/agents.js';
import type { TaskService } from '../domain/tasks.js';
import type { ArtifactManager } from '../domain/artifacts.js';
import type { ApprovalManager } from '../domain/approvals.js';
import type { ExecutionService } from '../domain/executions.js';
import type { HandoffService } from './handoffs.js';
import type { TeamBoard } from './board.js';
import type { LLMProvider } from '../runtime/providers/types.js';
import type { UsageLedger } from '../usage/ledger.js';
import type { BudgetGuard } from '../usage/budget-guard.js';
import { meteredGenerate } from '../usage/metered.js';
import { DomainError } from '../domain/errors.js';
import { humanStyle } from './humanize.js';

// TeamReporter — read-only system service (Blueprint 3.3). It is NOT an
// agent: no tools, no workspace writes, no code execution. It reads team
// state, aggregates recent events, and produces plain-language reports in
// the fixed five-section format. Reports are generated on demand — never
// per-event — to keep cost honest.

const EVENT_WINDOW = 40;

const REPORT_FORMAT = `You are the Team Reporter for a founder-led AI workforce.
Write a short plain-language report using EXACTLY these five sections:

1. **What happened?**
2. **What does it mean?**
3. **What is blocked?**
4. **What happens next?**
5. **Does the Founder need to decide anything?**

Rules:
- Write for a non-specialist founder; explain technical issues plainly.
- Base everything on the supplied facts — never invent progress.
- When ACU figures appear, say them plainly — "Builder used 3.2 ACU,
  18.6 left" — and never present reserved or unavailable numbers as spent.
- Keep each section to 1-3 short lines; leave a section as "(none)" if empty.
- End with a compact "Technical details" block (≤10 lines) only if needed.`;

function gatherFacts(s: {
  events: EventLog; agents: AgentRegistry; tasks: TaskService;
  artifacts: ArtifactManager; approvals: ApprovalManager;
  executions: ExecutionService; handoffs: HandoffService;
  usage?: UsageLedger; budget?: BudgetGuard;
}, projectId: string): string {
  const tasks = s.tasks.list(projectId);
  const pending = s.approvals.list(projectId).filter(a => a.status === 'pending');
  const events = s.events.listForProject(projectId, EVENT_WINDOW);
  const handoffs = s.handoffs.list(projectId);
  const sessions = s.executions.list(projectId)
    .filter(e => ['dispatched', 'running', 'awaiting_collection'].includes(e.status));
  const agents = s.agents.list();

  const lines: string[] = [];
  lines.push(`Tasks: ${tasks.length} total — ` +
    ['pending', 'in_progress', 'review', 'completed', 'blocked', 'failed']
      .map(st => `${st}: ${tasks.filter(t => t.status === st).length}`).join(', '));
  if (tasks.filter(t => t.status === 'failed').length) {
    for (const t of tasks.filter(t => t.status === 'failed')) {
      lines.push(`FAILED task: "${t.title}" (agent:${t.assignedAgent})`);
    }
  }
  if (pending.length) {
    lines.push(`Pending decisions: ${pending.map(a => `"${a.title}"`).join(', ')}`);
  }
  if (sessions.length) {
    lines.push(`Active execution sessions: ${sessions.map(e => `${e.id} (${e.status}, ${e.backend})`).join(', ')}`);
  }
  // Devin-agent-runtime: founder-facing reports include quota truth —
  // actual ACU consumed per agent and the internal budget each was given.
  // The Devin account's own quota is NOT exposed by the API, so it is
  // reported as internal allocation, never invented.
  if (s.usage) {
    const total = s.usage.sum({ projectId, kind: 'devin_acu' });
    if (total.count) {
      lines.push(`Devin ACU consumed (actual, all sessions): ${total.units}`);
    }
    const held = s.usage.reservedSum({ projectId, kind: 'devin_acu' });
    if (held.units) {
      lines.push(`Devin ACU reserved by in-flight sessions: ${held.units}`);
    }
    for (const a of agents) {
      // Budget figures come from the canonical account view — agent
      // budgets are agent-scoped (cross-project), matching what the
      // budget guard actually enforces. This project's share is shown
      // as context only.
      const account = s.usage.acuAccount(a.id);
      const usedHere = s.usage.sum({ projectId, agentId: a.id, kind: 'devin_acu' }).units;
      if (account.used || account.held || account.allocated != null) {
        lines.push(`Agent ${a.id} ACU: used ${account.used}` +
          (account.held ? `, reserved ${account.held}` : '') +
          (account.allocated != null
            ? `, budget ${account.allocated} (remaining ${account.remaining})`
            : ' (no budget set)') +
          (usedHere !== account.used ? ` — of which ${usedHere} in this project` : ''));
      }
    }
  }
  const pendingHandoffs = handoffs.filter(h => h.status === 'pending');
  if (pendingHandoffs.length) {
    lines.push(`Pending handoffs: ${pendingHandoffs.map(h => `${h.fromAgent}→${h.toAgent} "${h.objective.slice(0, 60)}"`).join('; ')}`);
  }
  lines.push(`Agents working: ${agents.filter(a => a.status === 'working').length}/${agents.length}`);
  lines.push('Recent activity (newest first):');
  for (const e of events.slice(0, EVENT_WINDOW)) {
    lines.push(`- [${e.type}] ${e.message}`);
  }
  return lines.join('\n');
}

export class TeamReporter {
  constructor(
    private board: TeamBoard,
    private deps: {
      events: EventLog; agents: AgentRegistry; tasks: TaskService;
      artifacts: ArtifactManager; approvals: ApprovalManager;
      executions: ExecutionService; handoffs: HandoffService;
      usage?: UsageLedger; budget?: BudgetGuard;
    },
    private provider: LLMProvider,
  ) {}

  /** Phase 8: reporter calls go through the same metered path as every
   *  other LLM call — budget-gated, reserved, reconciled to actuals. */
  private generate(messages: { role: 'system' | 'user'; content: string }[],
    projectId: string, opts: { maxTokens: number; priority: 'interactive' | 'normal' }) {
    return meteredGenerate(
      { provider: this.provider, usage: this.deps.usage, budget: this.deps.budget },
      { projectId, agentId: 'system:reporter' },
      { messages, tools: [], ...opts },
    );
  }

  /** On-demand aggregated report in the five-section format. */
  async report(projectId: string, language = 'vi'): Promise<TeamMessage> {
    try {
      const facts = gatherFacts(this.deps, projectId);
      const langNote = language === 'vi'
        ? 'Write the report in plain Vietnamese (technical details may keep English terms).'
        : 'Write the report in plain English.';
      const resp = await this.generate([
        { role: 'system', content: `${REPORT_FORMAT}\n- ${langNote}` },
        { role: 'user', content: `Current team state:\n\n${facts}` },
      ], projectId, { maxTokens: 900, priority: 'normal' });
      const label = this.provider.isDemo ? '[DEMO] ' : '';
      return this.board.post(projectId, 'reporter', 'system:reporter',
        `${label}${resp.content}`, { eventType: 'report' });
    } catch (e) {
      return this.fail(projectId, 'report', e);
    }
  }

  /** Read-only question answering about overall project progress. */
  async answer(projectId: string, question: string, language = 'vi'): Promise<TeamMessage> {
    if (!question.trim()) throw new DomainError('BAD_INPUT', 'question is required');
    try {
      const facts = gatherFacts(this.deps, projectId);
      const langNote = language === 'vi'
        ? 'Answer in plain Vietnamese.'
        : 'Answer in plain English.';
      const resp = await this.generate([
        { role: 'system', content:
          `You are the Team Reporter for a founder-led AI workforce — read-only.\n` +
          `Answer the Founder's question using only the supplied facts. ` +
          `Be brief and plain; say what you don't know. ${langNote}\n\n` +
          humanStyle(language) },
        { role: 'user', content: `Facts:\n${facts}\n\nQuestion: ${question.trim()}` },
      ], projectId, { maxTokens: 260, priority: 'interactive' });
      const label = this.provider.isDemo ? '[DEMO] ' : '';
      return this.board.post(projectId, 'reporter', 'system:reporter',
        `${label}${resp.content}`, { eventType: 'answer' });
    } catch (e) {
      return this.fail(projectId, 'answer', e);
    }
  }

  /** A provider outage must not leave the founder's question hanging with
   *  only a toast — the room gets an honest event line instead. Budget or
   *  policy failures still surface as API errors the Founder must see. */
  private fail(projectId: string, what: string, e: unknown): TeamMessage {
    if (e instanceof DomainError && e.code === 'LLM_PROVIDER_FAILED') {
      return this.board.post(projectId, 'event', 'system:reporter',
        `Team Reporter could not ${what === 'report' ? 'produce the report' : 'answer'} — ${e.message}`);
    }
    throw e;
  }
}
