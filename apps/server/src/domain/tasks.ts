import type { DatabaseSync } from 'node:sqlite';
import { newId, now, canTransition } from '@shos/shared';
import type { AgentTask, TaskStatus, TaskPriority } from '@shos/shared';
import { parseJson } from '../db/database.js';
import { notFound, invalidTransition, dependenciesNotMet, DomainError } from './errors.js';
import type { EventLog } from './event-log.js';
import type { AgentRegistry } from './agents.js';
import type { ApprovalManager } from './approvals.js';

interface TaskRow {
  id: string; project_id: string; title: string; description: string;
  assigned_agent: string; status: string; priority: string;
  dependencies: string; acceptance_criteria: string; artifacts: string;
  created_at: string; updated_at: string;
}

function toTask(r: TaskRow): AgentTask {
  return {
    id: r.id, projectId: r.project_id, title: r.title,
    description: r.description, assignedAgent: r.assigned_agent,
    status: r.status as TaskStatus, priority: r.priority as TaskPriority,
    dependencies: parseJson<string[]>(r.dependencies, []),
    acceptanceCriteria: parseJson<string[]>(r.acceptance_criteria, []),
    artifacts: parseJson<string[]>(r.artifacts, []),
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export interface TaskCreateInput {
  projectId: string;
  title: string;
  description?: string;
  assignedAgent?: string;
  priority?: TaskPriority;
  dependencies?: string[];
  acceptanceCriteria?: string[];
}

export class TaskService {
  // Set after construction to break the tasks↔approvals cycle.
  approvals!: ApprovalManager;

  constructor(
    private db: DatabaseSync,
    private events: EventLog,
    private agents: AgentRegistry,
  ) {}

  list(projectId: string): AgentTask[] {
    const rows = this.db.prepare(
      'SELECT * FROM tasks WHERE project_id = ? ORDER BY created_at ASC',
    ).all(projectId) as unknown as TaskRow[];
    return rows.map(toTask);
  }

  get(id: string): AgentTask {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined;
    if (!row) throw notFound(`Task '${id}'`);
    return toTask(row);
  }

  create(input: TaskCreateInput, actor = 'human'): AgentTask {
    if (!input.title?.trim()) throw new DomainError('BAD_INPUT', 'Task title is required');
    const assignee = input.assignedAgent ?? 'human';
    if (!this.agents.exists(assignee)) {
      throw new DomainError('BAD_INPUT', `Unknown assignee '${assignee}'`);
    }
    for (const dep of input.dependencies ?? []) {
      const d = this.get(dep); // throws if missing
      if (d.projectId !== input.projectId) {
        throw new DomainError('BAD_INPUT', `Dependency '${dep}' belongs to another project`);
      }
    }
    const t = now();
    const task: AgentTask = {
      id: newId('task'), projectId: input.projectId,
      title: input.title.trim(), description: input.description ?? '',
      assignedAgent: assignee, status: 'pending',
      priority: input.priority ?? 'medium',
      dependencies: input.dependencies ?? [],
      acceptanceCriteria: input.acceptanceCriteria ?? [],
      artifacts: [], createdAt: t, updatedAt: t,
    };
    this.db.prepare(`
      INSERT INTO tasks (id, project_id, title, description, assigned_agent, status,
        priority, dependencies, acceptance_criteria, artifacts, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(task.id, task.projectId, task.title, task.description, task.assignedAgent,
      task.status, task.priority, JSON.stringify(task.dependencies),
      JSON.stringify(task.acceptanceCriteria), '[]', task.createdAt, task.updatedAt);
    this.events.append(task.projectId, 'task.created', actor,
      `Task "${task.title}" created → ${task.assignedAgent}`, { taskId: task.id });
    return task;
  }

  update(id: string, patch: Partial<Pick<AgentTask,
    'title' | 'description' | 'assignedAgent' | 'priority' | 'dependencies' | 'acceptanceCriteria'
  >>, actor = 'human'): AgentTask {
    const task = this.get(id);
    if (patch.title !== undefined && !patch.title.trim()) {
      throw new DomainError('BAD_INPUT', 'Task title is required');
    }
    if (patch.assignedAgent && !this.agents.exists(patch.assignedAgent)) {
      throw new DomainError('BAD_INPUT', `Unknown assignee '${patch.assignedAgent}'`);
    }
    if (patch.dependencies) {
      for (const dep of patch.dependencies) {
        const d = this.get(dep);
        if (d.projectId !== task.projectId) {
          throw new DomainError('BAD_INPUT', `Dependency '${dep}' belongs to another project`);
        }
        if (dep === id) throw new DomainError('BAD_INPUT', 'Task cannot depend on itself');
      }
      if (this.wouldCreateCycle(id, patch.dependencies)) {
        throw new DomainError('DEPENDENCY_CYCLE', 'Dependency update would create a cycle');
      }
    }
    const next: AgentTask = {
      ...task, ...patch, id: task.id, status: task.status,
      title: patch.title === undefined ? task.title : patch.title.trim(),
      updatedAt: now(),
    };
    this.db.prepare(`
      UPDATE tasks SET title = ?, description = ?, assigned_agent = ?, priority = ?,
        dependencies = ?, acceptance_criteria = ?, updated_at = ?
      WHERE id = ?
    `).run(next.title, next.description, next.assignedAgent, next.priority,
      JSON.stringify(next.dependencies), JSON.stringify(next.acceptanceCriteria),
      next.updatedAt, id);
    this.events.append(task.projectId, 'task.updated', actor,
      `Task "${next.title}" updated`, { taskId: id, data: { changed: Object.keys(patch) } });
    return this.get(id);
  }

  transition(
    id: string,
    to: TaskStatus,
    actor = 'human',
    note?: string,
    opts?: { viaApproval?: boolean },
  ): AgentTask {
    const task = this.get(id);
    if (opts?.viaApproval) {
      // Internal path for ApprovalManager: only review → completed.
      if (to !== 'completed' || task.status !== 'review') {
        throw invalidTransition(task.status, to);
      }
    } else if (!canTransition(task.status, to)) {
      throw invalidTransition(task.status, to);
    }

    // Dependency gate: starting work requires every dep completed.
    if (to === 'in_progress' && task.status === 'pending' && task.dependencies.length > 0) {
      const missing = task.dependencies
        .map(d => this.get(d))
        .filter(d => d.status !== 'completed')
        .map(d => ({ id: d.id, title: d.title, status: d.status }));
      if (missing.length > 0) throw dependenciesNotMet(missing);
    }

    const t = now();
    this.db.prepare('UPDATE tasks SET status = ?, updated_at = ? WHERE id = ?')
      .run(to, t, id);
    this.events.append(task.projectId, 'task.status_changed', actor,
      `Task "${task.title}": ${task.status} → ${to}${note ? ` — ${note}` : ''}`,
      { taskId: id, data: { from: task.status, to, note } });

    // Agent status bookkeeping.
    if (to === 'in_progress') this.agents.setCurrentTask(task.assignedAgent, id);
    if (['completed', 'failed', 'cancelled', 'blocked', 'review', 'needs_approval'].includes(to)) {
      this.agents.setCurrentTask(task.assignedAgent, null);
    }

    // Entering review opens the human approval gate — the only path
    // to 'completed' goes through ApprovalManager.decide().
    if (to === 'review' && this.approvals) {
      this.approvals.requestForTaskReview(task, actor);
    }
    return this.get(id);
  }

  linkArtifact(taskId: string, artifactId: string): void {
    const task = this.get(taskId);
    if (!task.artifacts.includes(artifactId)) {
      task.artifacts.push(artifactId);
      this.db.prepare('UPDATE tasks SET artifacts = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(task.artifacts), now(), taskId);
    }
  }

  private wouldCreateCycle(taskId: string, newDeps: string[]): boolean {
    // DFS from each new dep — can we reach taskId?
    const visit = (id: string, seen: Set<string>): boolean => {
      if (id === taskId) return true;
      if (seen.has(id)) return false;
      seen.add(id);
      try {
        return this.get(id).dependencies.some(d => visit(d, seen));
      } catch { return false; }
    };
    return newDeps.some(d => visit(d, new Set()));
  }
}
