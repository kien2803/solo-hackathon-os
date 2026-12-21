import type { DatabaseSync } from 'node:sqlite';
import { newId, now } from '@shos/shared';
import type { AgentHandoff, AgentTask } from '@shos/shared';
import { notFound, DomainError } from '../domain/errors.js';
import { parseJson } from '../db/database.js';
import type { EventLog } from '../domain/event-log.js';
import type { AgentRegistry } from '../domain/agents.js';
import type { TaskService } from '../domain/tasks.js';
import type { TeamBoard } from './board.js';

// HandoffService — auditable agent→agent work transfer (Blueprint 3.4).
// Agents create handoffs through the `handoff.create` tool (capability
// `handoff.create`); acceptance is a Founder-level decision — the
// receiving agent never self-accepts. An accepted handoff can spawn a
// real task for the receiver, carrying the full context.

interface Row {
  id: string; project_id: string; from_agent: string; to_agent: string;
  task_id: string | null; result_task_id: string | null;
  objective: string; findings: string;
  artifacts: string; evidence: string; open_questions: string;
  acceptance_criteria: string; next_action: string; status: string;
  created_at: string; updated_at: string;
}

function toHandoff(r: Row): AgentHandoff {
  return {
    id: r.id, projectId: r.project_id, fromAgent: r.from_agent, toAgent: r.to_agent,
    taskId: r.task_id, resultTaskId: r.result_task_id,
    objective: r.objective, findings: r.findings,
    artifacts: parseJson<string[]>(r.artifacts, []),
    evidence: parseJson<string[]>(r.evidence, []),
    openQuestions: r.open_questions, acceptanceCriteria: r.acceptance_criteria,
    nextAction: r.next_action, status: r.status as AgentHandoff['status'],
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export interface HandoffInput {
  projectId: string;
  fromAgent: string;
  toAgent: string;
  taskId?: string | null;
  objective: string;
  findings?: string;
  artifacts?: string[];
  evidence?: string[];
  openQuestions?: string;
  acceptanceCriteria?: string;
  nextAction?: string;
}

export class HandoffService {
  constructor(
    private db: DatabaseSync,
    private events: EventLog,
    private agents: AgentRegistry,
    private tasks: TaskService,
    private board: TeamBoard,
  ) {}

  create(input: HandoffInput, actor: string): AgentHandoff {
    if (!input.objective?.trim()) {
      throw new DomainError('BAD_INPUT', 'handoff objective is required');
    }
    if (input.fromAgent === input.toAgent) {
      throw new DomainError('BAD_INPUT', 'cannot hand off to the same agent');
    }
    this.agents.get(input.fromAgent); // 404
    this.agents.get(input.toAgent);   // 404
    if (input.taskId) {
      const t = this.tasks.get(input.taskId);
      if (t.projectId !== input.projectId) {
        throw new DomainError('BAD_INPUT', 'handoff task belongs to another project');
      }
    }

    const t = now();
    const h: AgentHandoff = {
      id: newId('hoff'), projectId: input.projectId,
      fromAgent: input.fromAgent, toAgent: input.toAgent,
      taskId: input.taskId ?? null, resultTaskId: null,
      objective: input.objective.trim(),
      findings: input.findings ?? '', artifacts: input.artifacts ?? [],
      evidence: input.evidence ?? [], openQuestions: input.openQuestions ?? '',
      acceptanceCriteria: input.acceptanceCriteria ?? '',
      nextAction: input.nextAction ?? '', status: 'pending',
      createdAt: t, updatedAt: t,
    };
    this.db.prepare(`
      INSERT INTO agent_handoffs (id, project_id, from_agent, to_agent, task_id,
        objective, findings, artifacts, evidence, open_questions,
        acceptance_criteria, next_action, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
    `).run(h.id, h.projectId, h.fromAgent, h.toAgent, h.taskId, h.objective,
      h.findings, JSON.stringify(h.artifacts), JSON.stringify(h.evidence),
      h.openQuestions, h.acceptanceCriteria, h.nextAction, t, t);

    const fromName = this.agents.get(h.fromAgent).name;
    const toName = this.agents.get(h.toAgent).name;
    this.board.post(h.projectId, 'handoff', actor,
      `📦 ${fromName} → ${toName}: ${h.objective.slice(0, 160)}` +
      (h.nextAction ? ` — next: ${h.nextAction.slice(0, 100)}` : ''),
      { handoffId: h.id, taskId: h.taskId ?? undefined });
    this.events.append(h.projectId, 'handoff.created', actor,
      `${fromName} handed off to ${toName}: "${h.objective.slice(0, 80)}"`,
      { taskId: h.taskId, data: { handoffId: h.id } });
    return h;
  }

  list(projectId: string): AgentHandoff[] {
    const rows = this.db.prepare(
      'SELECT * FROM agent_handoffs WHERE project_id = ? ORDER BY created_at DESC',
    ).all(projectId) as unknown as Row[];
    return rows.map(toHandoff);
  }

  get(id: string): AgentHandoff {
    const row = this.db.prepare('SELECT * FROM agent_handoffs WHERE id = ?')
      .get(id) as Row | undefined;
    if (!row) throw notFound(`Handoff '${id}'`);
    return toHandoff(row);
  }

  /** Founder-level decision. Accepting optionally spawns the receiver's
   *  task — the handoff context becomes the task description. */
  decide(id: string, decision: 'accepted' | 'rejected',
    opts: { createTask?: boolean } = {}, actor = 'human'): AgentHandoff {
    const h = this.get(id);
    if (h.status !== 'pending') {
      throw new DomainError('HANDOFF_STATE', `handoff is already ${h.status}`, 409);
    }
    let task: AgentTask | null = null;
    if (decision === 'accepted' && opts.createTask) {
      task = this.tasks.create({
        projectId: h.projectId,
        title: h.objective.slice(0, 120),
        description:
          `Accepted handoff ${h.id} from agent:${h.fromAgent}.\n\n` +
          `## Objective\n${h.objective}\n\n## Findings\n${h.findings || '(none)'}\n\n` +
          `## Open questions\n${h.openQuestions || '(none)'}\n\n` +
          `## Acceptance criteria\n${h.acceptanceCriteria || '(none)'}\n\n` +
          `## Recommended next action\n${h.nextAction || '(none)'}`,
        assignedAgent: h.toAgent,
      }, actor);
      for (const artifactId of h.artifacts) {
        try { this.tasks.linkArtifact(task.id, artifactId); } catch { /* missing artifact — skip */ }
      }
    }
    this.db.prepare('UPDATE agent_handoffs SET status = ?, result_task_id = COALESCE(result_task_id, ?), updated_at = ? WHERE id = ?')
      .run(decision, task?.id ?? null, now(), id);
    this.board.post(h.projectId, 'handoff', actor,
      decision === 'accepted'
        ? `✅ Handoff ${id} accepted${task ? ` → task "${task.title}"` : ''}`
        : `❌ Handoff ${id} rejected`,
      { handoffId: id, taskId: task?.id ?? h.taskId ?? undefined });
    this.events.append(h.projectId, `handoff.${decision}`, actor,
      `Handoff ${id} ${decision}${task ? ` → task ${task.id}` : ''}`,
      { taskId: task?.id ?? h.taskId, data: { handoffId: id } });
    return this.get(id);
  }
}
