// Restart reconciliation — Phase 9. Nothing in-process survives a server
// restart, so rows that claim in-process work ("a run is running", "an
// agent is working on task X") are lies after boot. Reconcile them:
//
// - agent_runs stuck 'running' → 'failed' (the loop died with the server).
//   The task stays 'in_progress' — it is re-runnable and may have made
//   real progress before the restart.
// - agents stuck 'working' → 'idle' and current_task_id cleared. No run
//   survives, so no agent can honestly still be working.
// - execution_sessions in ACTIVE states are NOT touched: the worker lives
//   in the external backend (Orca runtime, Devin cloud) which may still
//   be running it. refresh() asks the backend for the truth; declaring
//   them dead here would be a guess. An event notes the ambiguity.
// - usage_reservations past expiry are deleted outright.
import type { DatabaseSync } from 'node:sqlite';
import type { EventLog } from './event-log.js';
import { now } from '@shos/shared';

const ACTIVE = "'dispatched','running','awaiting_collection'";

export function reconcileOnBoot(db: DatabaseSync, events: EventLog): {
  runsFailed: number; agentsFreed: number; sessionsPending: number;
} {
  const staleRuns = db.prepare(
    "SELECT id, project_id, task_id FROM agent_runs WHERE status = 'running'",
  ).all() as { id: string; project_id: string; task_id: string }[];

  db.exec('BEGIN');
  try {
    db.prepare(`
      UPDATE agent_runs SET status = 'failed', finished_at = ?,
        error = 'interrupted by server restart'
      WHERE status = 'running'
    `).run(now());
    db.prepare(`
      UPDATE agents SET status = 'idle', current_task_id = NULL
      WHERE status = 'working'
    `).run();
    db.prepare('DELETE FROM usage_reservations WHERE expires_at <= ?')
      .run(now());
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }

  for (const r of staleRuns) {
    events.append(r.project_id, 'run.interrupted', 'system',
      `Run ${r.id} was interrupted by a server restart and marked failed`,
      { taskId: r.task_id, data: { runId: r.id, reason: 'server_restart' } });
  }

  const pending = db.prepare(
    `SELECT id, project_id, task_id FROM execution_sessions WHERE status IN (${ACTIVE})`,
  ).all() as { id: string; project_id: string; task_id: string | null }[];
  for (const s of pending) {
    events.append(s.project_id, 'execution.restart_note', 'system',
      `Server restarted while session ${s.id} was active — ` +
      'backend status will be reconciled on next refresh',
      { taskId: s.task_id, data: { sessionId: s.id } });
  }

  const agentsFreed = staleRuns.length > 0
    ? (db.prepare("SELECT changes() AS n").get() as { n: number }).n
    : 0;
  return { runsFailed: staleRuns.length, agentsFreed, sessionsPending: pending.length };
}
