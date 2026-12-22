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
// - usage_reservations past expiry are deleted — EXCEPT holds of sessions
//   the remote may still be driving (dispatched/running, remote_pending).
//   Same predicate as ledger.reservedSum(): a live session's hold must
//   never expire, or freed headroom gets re-spent while spend grows.
import type { DatabaseSync } from 'node:sqlite';
import type { EventLog } from './event-log.js';
import { now } from '@shos/shared';

const ACTIVE = "'dispatched','running','awaiting_collection'";

export function reconcileOnBoot(db: DatabaseSync, events: EventLog): {
  runsFailed: number; agentsFreed: number; sessionsPending: number;
} {
  // Runs driven by an external session are NOT lies — the worker may still
  // be alive in the backend. Only in-process runs (no session link, or a
  // link to a session that is itself no longer active) are declared dead;
  // linked-active runs are re-attached by runner.resumeDetached().
  const staleRuns = db.prepare(`
    SELECT r.id, r.project_id, r.task_id FROM agent_runs r
    WHERE r.status = 'running'
      AND (r.execution_session_id IS NULL
        OR r.execution_session_id NOT IN (
          SELECT id FROM execution_sessions WHERE status IN (${ACTIVE})))
  `).all() as { id: string; project_id: string; task_id: string }[];

  let agentsFreed = 0;
  db.exec('BEGIN');
  try {
    db.prepare(`
      UPDATE agent_runs SET status = 'failed', finished_at = ?,
        error = 'interrupted by server restart'
      WHERE status = 'running'
        AND (execution_session_id IS NULL
          OR execution_session_id NOT IN (
            SELECT id FROM execution_sessions WHERE status IN (${ACTIVE})))
    `).run(now());
    agentsFreed = Number(db.prepare(`
      UPDATE agents SET status = 'idle', current_task_id = NULL
      WHERE status = 'working'
    `).run().changes);
    db.prepare(`DELETE FROM usage_reservations WHERE expires_at <= ?
      AND (execution_session_id IS NULL
        OR execution_session_id NOT IN (
          SELECT id FROM execution_sessions
          WHERE status IN ('dispatched','running') OR remote_pending = 1))`)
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

  // Sessions needing post-restart reconciliation: still-active ones, plus
  // cancelled-but-unconfirmed ones (remote_pending) whose remote worker
  // may still be live — refresh() resumes polling either way.
  const pending = db.prepare(
    `SELECT id, project_id, task_id, status, remote_pending FROM execution_sessions
     WHERE status IN (${ACTIVE}) OR remote_pending = 1`,
  ).all() as { id: string; project_id: string; task_id: string | null;
    status: string; remote_pending: number }[];
  for (const s of pending) {
    events.append(s.project_id, 'execution.restart_note', 'system',
      s.remote_pending
        ? `Server restarted while cancelled session ${s.id} still had an ` +
          'unconfirmed remote stop — refresh() keeps polling until the backend settles'
        : `Server restarted while session ${s.id} was active — ` +
          'backend status will be reconciled on next refresh',
      { taskId: s.task_id, data: { sessionId: s.id } });
  }

  return { runsFailed: staleRuns.length, agentsFreed, sessionsPending: pending.length };
}
