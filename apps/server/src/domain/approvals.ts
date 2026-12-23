import type { DatabaseSync } from 'node:sqlite';
import { newId, now } from '@shos/shared';
import type { ApprovalRequest, AgentTask } from '@shos/shared';
import { notFound, DomainError } from './errors.js';
import type { EventLog } from './event-log.js';
import type { TaskService } from './tasks.js';
import type { ProposedTask } from '../runtime/plan.js';
import { parseJson } from '../db/database.js';

interface ApprovalRow {
  id: string; project_id: string; task_id: string | null; type: string;
  title: string; description: string; risk: string; payload: string;
  status: string; requested_by: string; resolved_by: string | null;
  resolution: string | null; created_at: string; resolved_at: string | null;
}

function toApproval(r: ApprovalRow): ApprovalRequest {
  return {
    id: r.id, projectId: r.project_id, taskId: r.task_id, type: r.type,
    title: r.title, description: r.description, risk: r.risk, payload: r.payload,
    status: r.status as ApprovalRequest['status'],
    requestedBy: r.requested_by, resolvedBy: r.resolved_by,
    resolution: r.resolution, createdAt: r.created_at, resolvedAt: r.resolved_at,
  };
}

// ApprovalManager — the human-in-the-loop gate. Action types that require
// human decision are enumerated here; agents cannot extend this list or
// grant themselves permissions.
export class ApprovalManager {
  tasks!: TaskService; // wired post-construction (tasks ↔ approvals cycle)

  constructor(private db: DatabaseSync, private events: EventLog) {}

  list(projectId: string, status?: string): ApprovalRequest[] {
    const rows = status
      ? this.db.prepare(
          'SELECT * FROM approvals WHERE project_id = ? AND status = ? ORDER BY created_at DESC',
        ).all(projectId, status)
      : this.db.prepare(
          'SELECT * FROM approvals WHERE project_id = ? ORDER BY created_at DESC',
        ).all(projectId);
    return (rows as unknown as ApprovalRow[]).map(toApproval);
  }

  get(id: string): ApprovalRequest {
    const row = this.db.prepare('SELECT * FROM approvals WHERE id = ?').get(id) as ApprovalRow | undefined;
    if (!row) throw notFound(`Approval '${id}'`);
    return toApproval(row);
  }

  // Called by TaskService when a task enters 'review'.
  requestForTaskReview(task: AgentTask, requestedBy: string): ApprovalRequest {
    const existing = this.db.prepare(`
      SELECT id FROM approvals
      WHERE task_id = ? AND type = 'task_review' AND status = 'pending'
    `).get(task.id);
    if (existing) return this.get((existing as { id: string }).id);

    const approval: ApprovalRequest = {
      id: newId('apr'), projectId: task.projectId, taskId: task.id,
      type: 'task_review',
      title: `Review: ${task.title}`,
      description: `Task submitted for review by ${requestedBy}. Acceptance criteria:\n` +
        (task.acceptanceCriteria.length
          ? task.acceptanceCriteria.map(c => `• ${c}`).join('\n')
          : '• (none declared)'),
      risk: '',
      payload: JSON.stringify({
        taskId: task.id, artifacts: task.artifacts,
        acceptanceCriteria: task.acceptanceCriteria,
      }),
      status: 'pending', requestedBy,
      resolvedBy: null, resolution: null,
      createdAt: now(), resolvedAt: null,
    };
    this.insert(approval);
    this.events.append(task.projectId, 'approval.requested', requestedBy,
      `Review requested for "${task.title}"`, { taskId: task.id, data: { approvalId: approval.id } });
    return approval;
  }

  // Orchestrator plan proposal — high-risk action surfaced for human
  // decision. The plan is stored in `payload` and only becomes real tasks
  // when the human approves.
  requestPlanProposal(projectId: string, goal: string, tasks: ProposedTask[],
    requestedBy: string, demo: boolean): ApprovalRequest {
    // Idempotent per pending goal: a second decompose for the same goal
    // returns the existing proposal instead of queueing a duplicate that
    // would materialize the same graph twice.
    const pending = this.db.prepare(`
      SELECT id, payload FROM approvals
      WHERE project_id = ? AND type = 'plan_proposal' AND status = 'pending'
    `).all(projectId) as { id: string; payload: string }[];
    const dup = pending.find(r => parseJson<{ goal?: string }>(r.payload, {}).goal === goal);
    if (dup) return this.get(dup.id);

    const lines = tasks.map((t, i) =>
      `${i + 1}. ${t.title} → ${t.agent}` +
      (t.dependencies.length ? ` (after ${t.dependencies.map(d => d + 1).join(', ')})` : '') +
      (t.rationale ? `\n   ↳ ${t.rationale}` : ''));
    const approval: ApprovalRequest = {
      id: newId('apr'), projectId, taskId: null,
      type: 'plan_proposal',
      title: `Plan proposal: ${goal}`,
      description:
        `Orchestrator proposed ${tasks.length} task(s) for "${goal}":\n\n` +
        lines.join('\n') +
        `\n\nApproving creates all tasks with the declared dependencies.` +
        (demo ? `\n\n> ⚠️ DEMO MODE — proposed by DemoProvider, not a real planner.` : ''),
      risk: 'medium',
      payload: JSON.stringify({ goal, tasks, demo }),
      status: 'pending', requestedBy,
      resolvedBy: null, resolution: null,
      createdAt: now(), resolvedAt: null,
    };
    this.insert(approval);
    this.events.append(projectId, 'plan.proposed', requestedBy,
      `Orchestrator proposed ${tasks.length}-task plan for "${goal}"`,
      { data: { approvalId: approval.id, tasks: tasks.length, demo } });
    return approval;
  }

  decide(id: string, decision: 'approved' | 'rejected' | 'changes_requested',
    resolution = '', actor = 'human'): ApprovalRequest {
    const approval = this.get(id);
    // Phase 9: idempotent — retrying the SAME decision returns the
    // resolved approval; a DIFFERENT decision is a real conflict.
    if (approval.status !== 'pending') {
      if (approval.status === decision) return approval;
      throw new DomainError('ALREADY_RESOLVED', `Approval '${id}' is already ${approval.status}`, 409);
    }
    const t = now();
    // Phase 9: the decision, the task transitions it drives, and any plan
    // materialization are ONE transaction — a crash can never leave an
    // 'approved' approval with half-materialized tasks.
    this.db.exec('BEGIN');
    try {
      this.db.prepare(`
        UPDATE approvals SET status = ?, resolved_by = ?, resolution = ?, resolved_at = ?
        WHERE id = ?
      `).run(decision, actor, resolution, t, id);
      this.events.append(approval.projectId, `approval.${decision}`, actor,
        `Approval "${approval.title}" → ${decision}${resolution ? ` — ${resolution}` : ''}`,
        { taskId: approval.taskId, data: { approvalId: id } });

      // Drive the underlying task through the status machine.
      if (approval.type === 'task_review' && approval.taskId) {
        if (decision === 'approved') {
          this.tasks.transition(approval.taskId, 'completed', actor,
            `Approved${resolution ? `: ${resolution}` : ''}`, { viaApproval: true });
        } else {
          this.tasks.transition(approval.taskId, 'in_progress', actor,
            `${decision === 'rejected' ? 'Rejected' : 'Changes requested'}${resolution ? `: ${resolution}` : ''}`);
        }
      }

      // Materialize an approved orchestrator plan into real tasks.
      if (approval.type === 'plan_proposal' && decision === 'approved') {
        this.executePlanProposal(approval, actor);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return this.get(id);
  }

  private executePlanProposal(approval: ApprovalRequest, actor: string): void {
    const { tasks: plan } = JSON.parse(approval.payload) as { tasks: ProposedTask[] };
    const ids: string[] = [];
    try {
      for (const [i, p] of plan.entries()) {
        const created = this.tasks.create({
          projectId: approval.projectId,
          title: p.title,
          description: `${p.description}` +
            (p.rationale ? `\n\nWhy: ${p.rationale}` : '') +
            `\n\n[proposed by orchestrator — plan ${approval.id}]`,
          assignedAgent: p.agent,
          dependencies: p.dependencies.map(d => ids[d]),
          acceptanceCriteria: p.acceptanceCriteria,
        }, actor);
        ids[i] = created.id;
      }
    } catch (e) {
      // The approval decision stands (the human did approve) but materializing
      // failed partway — make that loudly visible instead of silent.
      this.events.append(approval.projectId, 'plan.execute_failed', actor,
        `Plan execution failed after ${ids.length}/${plan.length} tasks: ${(e as Error).message}`,
        { data: { approvalId: approval.id, created: ids } });
      throw e;
    }
    this.events.append(approval.projectId, 'plan.executed', actor,
      `Orchestrator plan executed — ${ids.length} task(s) created`,
      { data: { approvalId: approval.id, tasks: ids } });
  }

  private insert(a: ApprovalRequest): void {
    this.db.prepare(`
      INSERT INTO approvals (id, project_id, task_id, type, title, description, risk,
        payload, status, requested_by, resolved_by, resolution, created_at, resolved_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(a.id, a.projectId, a.taskId, a.type, a.title, a.description, a.risk,
      a.payload, a.status, a.requestedBy, a.resolvedBy, a.resolution,
      a.createdAt, a.resolvedAt);
  }
}
