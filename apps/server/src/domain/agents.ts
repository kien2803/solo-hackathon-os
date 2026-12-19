import type { DatabaseSync } from 'node:sqlite';
import { newId, now } from '@shos/shared';
import type { Agent, AgentStatus } from '@shos/shared';
import { parseJson } from '../db/database.js';
import { notFound, DomainError } from './errors.js';
import type { EventLog } from './event-log.js';

interface AgentRow {
  id: string; name: string; role: string; description: string;
  capabilities: string; model: string | null; status: string;
  current_task_id: string | null; created_at: string;
}

function toAgent(r: AgentRow): Agent {
  return {
    id: r.id, name: r.name, role: r.role, description: r.description,
    capabilities: parseJson<string[]>(r.capabilities, []),
    model: r.model, status: r.status as AgentStatus,
    currentTaskId: r.current_task_id, createdAt: r.created_at,
  };
}

// The default agent team — capabilities are the tool allowlist that
// ToolExecutor (M2+) will enforce per agent.
const SEED_AGENTS: Omit<Agent, 'status' | 'currentTaskId' | 'createdAt'>[] = [
  {
    id: 'orchestrator', name: 'Orchestrator', role: 'Central Manager',
    description: 'Decomposes goals into tasks, routes work to agents, manages dependencies, verifies deliverables.',
    capabilities: ['task.decompose', 'task.assign', 'review.verify'],
    model: null,
  },
  {
    id: 'research', name: 'Research Agent', role: 'Research Analyst',
    description: 'Analyzes requirements, studies technologies and competitors, produces research reports and risk registers.',
    capabilities: ['workspace.read', 'artifact.write'],
    model: null,
  },
  {
    id: 'architect', name: 'Architect Agent', role: 'Software Architect',
    description: 'Designs system architecture, component specs, API contracts and implementation plans.',
    capabilities: ['workspace.read', 'artifact.write', 'diagram.render'],
    model: null,
  },
  {
    id: 'builder', name: 'Builder Agent', role: 'Software Engineer',
    description: 'Implements approved plans: source code, API integration, tests and build reports.',
    capabilities: ['workspace.read', 'artifact.write', 'code.edit', 'test.run'],
    model: null,
  },
  {
    id: 'debugger', name: 'Debugger Agent', role: 'Debugging Engineer',
    description: 'Root-cause analysis: observe → reproduce → diagnose → hypothesize → verify → fix → retest.',
    capabilities: ['workspace.read', 'logs.read', 'code.edit', 'test.run', 'artifact.write'],
    model: null,
  },
  {
    id: 'evaluator', name: 'Evaluator Agent', role: 'QA & Evaluation Specialist',
    description: 'Builds test plans, runs evaluations against acceptance criteria, analyzes failure patterns.',
    capabilities: ['workspace.read', 'test.run', 'artifact.write'],
    model: null,
  },
];

export class AgentRegistry {
  constructor(private db: DatabaseSync, private events: EventLog) {}

  seedIfEmpty(): void {
    const n = (this.db.prepare('SELECT COUNT(*) AS n FROM agents').get() as { n: number }).n;
    if (n > 0) return;
    const stmt = this.db.prepare(`
      INSERT INTO agents (id, name, role, description, capabilities, model, status, current_task_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'idle', NULL, ?)
    `);
    for (const a of SEED_AGENTS) {
      stmt.run(a.id, a.name, a.role, a.description, JSON.stringify(a.capabilities), a.model, now());
    }
  }

  list(): Agent[] {
    const rows = this.db.prepare('SELECT * FROM agents ORDER BY rowid').all() as unknown as AgentRow[];
    return rows.map(toAgent);
  }

  get(id: string): Agent {
    const row = this.db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as AgentRow | undefined;
    if (!row) throw notFound(`Agent '${id}'`);
    return toAgent(row);
  }

  exists(id: string): boolean {
    if (id === 'human' || id === 'system') return true;
    return !!this.db.prepare('SELECT 1 FROM agents WHERE id = ?').get(id);
  }

  update(id: string, patch: { status?: AgentStatus; model?: string | null }, actor = 'human'): Agent {
    const agent = this.get(id);
    const status = patch.status ?? agent.status;
    if (!['idle', 'working', 'paused', 'error'].includes(status)) {
      throw new DomainError('BAD_STATUS', `Invalid agent status '${status}'`);
    }
    const model = patch.model === undefined ? agent.model : patch.model;
    this.db.prepare('UPDATE agents SET status = ?, model = ? WHERE id = ?')
      .run(status, model, id);
    return this.get(id);
  }

  // Internal — called by TaskService on status transitions.
  setCurrentTask(agentId: string, taskId: string | null): void {
    if (!this.exists(agentId) || agentId === 'human' || agentId === 'system') return;
    this.db.prepare('UPDATE agents SET status = ?, current_task_id = ? WHERE id = ?')
      .run(taskId ? 'working' : 'idle', taskId, agentId);
  }
}
