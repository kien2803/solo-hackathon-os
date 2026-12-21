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
import { DomainError } from '../domain/errors.js';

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
- Keep each section to 1-3 short lines; leave a section as "(none)" if empty.
- End with a compact "Technical details" block (≤10 lines) only if needed.`;

function gatherFacts(s: {
  events: EventLog; agents: AgentRegistry; tasks: TaskService;
  artifacts: ArtifactManager; approvals: ApprovalManager;
  executions: ExecutionService; handoffs: HandoffService;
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
      usage?: UsageLedger;
    },
    private provider: LLMProvider,
  ) {}

  /** Ledger bookkeeping shared by report() and answer(). */
  private record(resp: { usage?: { promptTokens: number; completionTokens: number } },
    projectId: string): void {
    this.deps.usage?.record({
      projectId, agentId: 'system:reporter',
      provider: this.provider.name, model: this.provider.model,
      kind: 'llm_tokens',
      inputTokens: resp.usage?.promptTokens ?? null,
      outputTokens: resp.usage?.completionTokens ?? null,
      metricSource: resp.usage
        ? (this.provider.isDemo ? 'estimated' : 'actual')
        : 'unavailable',
    });
  }

  /** On-demand aggregated report in the five-section format. */
  async report(projectId: string, language = 'vi'): Promise<TeamMessage> {
    const facts = gatherFacts(this.deps, projectId);
    const langNote = language === 'vi'
      ? 'Write the report in plain Vietnamese (technical details may keep English terms).'
      : 'Write the report in plain English.';
    const resp = await this.provider.generate({
      messages: [
        { role: 'system', content: `${REPORT_FORMAT}\n- ${langNote}` },
        { role: 'user', content: `Current team state:\n\n${facts}` },
      ],
      tools: [],
    });
    this.record(resp, projectId);
    const label = this.provider.isDemo ? '[DEMO] ' : '';
    return this.board.post(projectId, 'reporter', 'system:reporter',
      `${label}${resp.content}`, { eventType: 'report' });
  }

  /** Read-only question answering about overall project progress. */
  async answer(projectId: string, question: string, language = 'vi'): Promise<TeamMessage> {
    if (!question.trim()) throw new DomainError('BAD_INPUT', 'question is required');
    const facts = gatherFacts(this.deps, projectId);
    const langNote = language === 'vi'
      ? 'Answer in plain Vietnamese.'
      : 'Answer in plain English.';
    const resp = await this.provider.generate({
      messages: [
        { role: 'system', content:
          `You are the Team Reporter for a founder-led AI workforce — read-only.\n` +
          `Answer the Founder's question using only the supplied facts. ` +
          `Be brief and plain; say what you don't know. ${langNote}` },
        { role: 'user', content: `Facts:\n${facts}\n\nQuestion: ${question.trim()}` },
      ],
      tools: [],
    });
    this.record(resp, projectId);
    const label = this.provider.isDemo ? '[DEMO] ' : '';
    return this.board.post(projectId, 'reporter', 'system:reporter',
      `${label}${resp.content}`, { eventType: 'answer' });
  }
}
