import type { DatabaseSync } from 'node:sqlite';
import { newId, now } from '@shos/shared';
import type { AgentRun, RunStatus } from '@shos/shared';
import { notFound } from './errors.js';
import type { EventLog } from './event-log.js';
import type { WorkspaceManager } from '../workspace/workspace.js';

interface RunRow {
  id: string; project_id: string; task_id: string; agent_id: string;
  provider: string; demo: number; status: string; iterations: number;
  artifacts_written: number; summary: string; error: string;
  trace_path: string | null; started_at: string; finished_at: string | null;
}

function toRun(r: RunRow): AgentRun {
  return {
    id: r.id, projectId: r.project_id, taskId: r.task_id, agentId: r.agent_id,
    provider: r.provider, demo: r.demo === 1, status: r.status as RunStatus,
    iterations: r.iterations, artifactsWritten: r.artifacts_written,
    summary: r.summary, error: r.error, tracePath: r.trace_path,
    startedAt: r.started_at, finishedAt: r.finished_at,
  };
}

// RunService — the durable record of every agent execution. Traces live in
// the project workspace under logs/agent-traces/<runId>.json.
export class RunService {
  constructor(
    private db: DatabaseSync,
    private events: EventLog,
    private workspace: WorkspaceManager,
  ) {}

  start(input: { projectId: string; taskId: string; agentId: string; provider: string; demo: boolean }): AgentRun {
    const run: AgentRun = {
      id: newId('run'), projectId: input.projectId, taskId: input.taskId,
      agentId: input.agentId, provider: input.provider, demo: input.demo,
      status: 'running', iterations: 0, artifactsWritten: 0, summary: '',
      error: '', tracePath: null, startedAt: now(), finishedAt: null,
    };
    this.db.prepare(`
      INSERT INTO agent_runs (id, project_id, task_id, agent_id, provider, demo,
        status, iterations, artifacts_written, summary, error, trace_path, started_at, finished_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(run.id, run.projectId, run.taskId, run.agentId, run.provider,
      run.demo ? 1 : 0, run.status, run.iterations, run.artifactsWritten,
      run.summary, run.error, run.tracePath, run.startedAt, run.finishedAt);
    return run;
  }

  finish(id: string, patch: {
    status: RunStatus; iterations: number; artifactsWritten: number;
    summary?: string; error?: string; tracePath?: string | null;
  }): AgentRun {
    this.get(id);
    this.db.prepare(`
      UPDATE agent_runs SET status = ?, iterations = ?, artifacts_written = ?,
        summary = ?, error = ?, trace_path = ?, finished_at = ?
      WHERE id = ?
    `).run(patch.status, patch.iterations, patch.artifactsWritten,
      patch.summary ?? '', patch.error ?? '', patch.tracePath ?? null, now(), id);
    return this.get(id);
  }

  get(id: string): AgentRun {
    const row = this.db.prepare('SELECT * FROM agent_runs WHERE id = ?').get(id) as RunRow | undefined;
    if (!row) throw notFound(`Run '${id}'`);
    return toRun(row);
  }

  listForTask(taskId: string): AgentRun[] {
    const rows = this.db.prepare(
      'SELECT * FROM agent_runs WHERE task_id = ? ORDER BY started_at DESC',
    ).all(taskId) as unknown as RunRow[];
    return rows.map(toRun);
  }

  listForProject(projectId: string, limit = 50): AgentRun[] {
    const rows = this.db.prepare(
      'SELECT * FROM agent_runs WHERE project_id = ? ORDER BY started_at DESC LIMIT ?',
    ).all(projectId, limit) as unknown as RunRow[];
    return rows.map(toRun);
  }

  writeTrace(run: AgentRun, trace: unknown): string | null {
    const rel = `logs/agent-traces/${run.id}.json`;
    try {
      this.workspace.writeFile(run.projectId, rel, JSON.stringify(trace, null, 2));
      return rel;
    } catch {
      return null;
    }
  }

  readTrace(id: string): string | null {
    const run = this.get(id);
    if (!run.tracePath) return null;
    try {
      return this.workspace.readFile(run.projectId, run.tracePath);
    } catch {
      return null;
    }
  }

  noteEvent(projectId: string, type: string, actor: string, message: string, taskId: string | null, data: Record<string, unknown> = {}): void {
    this.events.append(projectId, type, actor, message, { taskId, data });
  }
}
