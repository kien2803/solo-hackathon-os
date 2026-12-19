import type { DatabaseSync } from 'node:sqlite';
import { newId, now } from '@shos/shared';
import type { ActivityEvent } from '@shos/shared';

interface EventRow {
  id: string; project_id: string; task_id: string | null;
  type: string; actor: string; message: string; data: string;
  created_at: string;
}

function toEvent(r: EventRow): ActivityEvent {
  return {
    id: r.id, projectId: r.project_id, taskId: r.task_id,
    type: r.type, actor: r.actor, message: r.message,
    data: r.data, createdAt: r.created_at,
  };
}

// Append-only audit log. Every mutation in the system writes here —
// history is derived from events, never reconstructed.
export class EventLog {
  constructor(private db: DatabaseSync) {}

  append(
    projectId: string,
    type: string,
    actor: string,
    message: string,
    opts: { taskId?: string | null; data?: Record<string, unknown> } = {},
  ): ActivityEvent {
    const event: ActivityEvent = {
      id: newId('evt'), projectId, taskId: opts.taskId ?? null,
      type, actor, message,
      data: JSON.stringify(opts.data ?? {}),
      createdAt: now(),
    };
    this.db.prepare(`
      INSERT INTO events (id, project_id, task_id, type, actor, message, data, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.id, event.projectId, event.taskId, event.type,
      event.actor, event.message, event.data, event.createdAt,
    );
    return event;
  }

  listForProject(projectId: string, limit = 100): ActivityEvent[] {
    const rows = this.db.prepare(`
      SELECT * FROM events WHERE project_id = ?
      ORDER BY created_at DESC, id DESC LIMIT ?
    `).all(projectId, limit) as unknown as EventRow[];
    return rows.map(toEvent);
  }

  listForTask(taskId: string, limit = 100): ActivityEvent[] {
    const rows = this.db.prepare(`
      SELECT * FROM events WHERE task_id = ?
      ORDER BY created_at ASC, id ASC LIMIT ?
    `).all(taskId, limit) as unknown as EventRow[];
    return rows.map(toEvent);
  }

  countsByType(projectId: string): Record<string, number> {
    const rows = this.db.prepare(`
      SELECT type, COUNT(*) AS n FROM events WHERE project_id = ? GROUP BY type
    `).all(projectId) as unknown as { type: string; n: number }[];
    return Object.fromEntries(rows.map(r => [r.type, r.n]));
  }
}
