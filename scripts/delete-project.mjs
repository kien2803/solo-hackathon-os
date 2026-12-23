// One-off: fully delete a project + all project-scoped rows.
// No ON DELETE CASCADE exists and PRAGMA foreign_keys = ON, so children
// must go before parents. Run: node scripts/delete-project.mjs <projectId>
import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';

const PID = process.argv[2];
if (!PID) { console.error('usage: delete-project.mjs <projectId>'); process.exit(1); }

const db = new DatabaseSync('data/solo-hackathon.db');
db.exec('PRAGMA foreign_keys = ON');

const project = db.prepare('SELECT id, name FROM projects WHERE id = ?').get(PID);
if (!project) { console.error(`project ${PID} not found`); process.exit(1); }
console.log(`Deleting project: ${project.name} (${PID})`);

const counts = {};
const del = (label, sql, ...params) => {
  counts[label] = db.prepare(sql).run(...params).changes;
};

db.exec('BEGIN');
try {
  // children of conversations / artifacts first
  del('messages', `DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE project_id = ?)`, PID);
  del('artifact_versions', `DELETE FROM artifact_versions WHERE artifact_id IN (SELECT id FROM artifacts WHERE project_id = ?)`, PID);
  // task/project referencing tables
  del('agent_handoffs', `DELETE FROM agent_handoffs WHERE project_id = ?`, PID);
  del('agent_runs', `DELETE FROM agent_runs WHERE project_id = ?`, PID);
  del('execution_sessions', `DELETE FROM execution_sessions WHERE project_id = ?`, PID);
  del('conversations', `DELETE FROM conversations WHERE project_id = ?`, PID);
  del('usage_reservations', `DELETE FROM usage_reservations WHERE project_id = ?`, PID);
  del('usage_records', `DELETE FROM usage_records WHERE project_id = ?`, PID);
  del('approvals', `DELETE FROM approvals WHERE project_id = ?`, PID);
  del('events', `DELETE FROM events WHERE project_id = ?`, PID);
  del('team_messages', `DELETE FROM team_messages WHERE project_id = ?`, PID);
  del('project_repositories', `DELETE FROM project_repositories WHERE project_id = ?`, PID);
  del('evidence', `DELETE FROM evidence WHERE project_id = ?`, PID);
  del('artifacts', `DELETE FROM artifacts WHERE project_id = ?`, PID);
  // un-FK'd dangling refs
  del('agents.current_task_id', `UPDATE agents SET current_task_id = NULL WHERE current_task_id IN (SELECT id FROM tasks WHERE project_id = ?)`, PID);
  del('budget_policies.task', `DELETE FROM budget_policies WHERE scope = 'task' AND scope_id IN (SELECT id FROM tasks WHERE project_id = ?)`, PID);
  del('budget_policies.project', `DELETE FROM budget_policies WHERE scope = 'project' AND scope_id = ?`, PID);
  del('tasks', `DELETE FROM tasks WHERE project_id = ?`, PID);
  del('projects', `DELETE FROM projects WHERE id = ?`, PID);
  // audit the deletion as a global event (project_id '' = global scope)
  db.prepare(`INSERT INTO events (id, project_id, task_id, type, actor, message, data, created_at)
              VALUES (?, '', NULL, 'project.deleted', 'human', ?, ?, ?)`)
    .run(`evt_${crypto.randomBytes(12).toString('hex')}`,
         `Project "${project.name}" (${PID}) manually deleted — DB rows, workspace, GitHub repo, local clone`,
         JSON.stringify({ projectId: PID, name: project.name, counts }),
         new Date().toISOString());
  db.exec('COMMIT');
} catch (e) {
  db.exec('ROLLBACK');
  throw e;
}
console.log('Deleted rows:', JSON.stringify(counts, null, 2));
