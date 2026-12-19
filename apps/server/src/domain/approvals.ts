import type { DatabaseSync } from 'node:sqlite';
import { newId, now } from '@shos/shared';
import type { ApprovalRequest, AgentTask } from '@shos/shared';
import { notFound, DomainError } from './errors.js';
import type { EventLog } from './event-log.js';
import type { TaskService } from './tasks.js';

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

  decide(id: string, decision: 'approved' | 'rejected' | 'changes_requested',
    resolution = '', actor = 'human'): ApprovalRequest {
    const approval = this.get(id);
    if (approval.status !== 'pending') {
      throw new DomainError('ALREADY_RESOLVED', `Approval '${id}' is already ${approval.status}`, 409);
    }
    const t = now();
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
    return this.get(id);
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
