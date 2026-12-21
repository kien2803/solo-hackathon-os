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

// The default agent team (Dreamer roster). IDs are stable — historical
// tasks/runs reference them. `capabilities` is the tool allowlist the
// executor enforces; it lists only tools that actually exist.
const SEED_AGENTS: Omit<Agent, 'status' | 'currentTaskId' | 'createdAt'>[] = [
  {
    id: 'orchestrator', name: 'Orchestrator', role: 'Chief of Staff',
    description: 'Breaks the approved goal into tasks, tracks dependencies, surfaces decisions, reports progress. Delivers reports/progress-report.md.',
    capabilities: ['task.decompose', 'task.assign', 'review.verify', 'handoff.create'],
    model: null,
  },
  {
    id: 'research', name: 'Product Strategist', role: 'Product Strategy',
    description: 'Defines users, pain, current workflow, alternatives, willingness-to-pay hypotheses, validation plan. Delivers research/problem-brief.md.',
    capabilities: ['workspace.read', 'artifact.write', 'evidence.record', 'research.web', 'handoff.create'],
    model: null,
  },
  {
    id: 'innovator', name: 'Innovation Researcher', role: 'Innovation Research',
    description: 'Explores solution concepts, meaningful differentiation, AI necessity, organizer API fit, risks. Delivers innovation/solution-concept.md.',
    capabilities: ['workspace.read', 'artifact.write', 'evidence.record', 'research.web', 'handoff.create'],
    model: null,
  },
  {
    id: 'architect', name: 'Solution Architect', role: 'Solution Architecture',
    description: 'Defines system boundaries, components, data flow, API contracts, evaluation, privacy, failure handling. Delivers architecture/solution-architecture.md.',
    capabilities: ['workspace.read', 'artifact.write', 'evidence.record', 'handoff.create'],
    model: null,
  },
  {
    id: 'builder', name: 'MVP Builder', role: 'MVP Planning',
    description: 'Turns approved design into an MVP backlog, acceptance criteria, build sequence, and coding-agent prompts. Can delegate slices to an external coding agent via execution.delegate; results return for human review. Delivers implementation/mvp-build-plan.md.',
    capabilities: ['workspace.read', 'artifact.write', 'evidence.record', 'execution.delegate', 'handoff.create'],
    model: null,
  },
  {
    id: 'evaluator', name: 'Critic / Jury Reviewer', role: 'Jury Review',
    description: 'Challenges assumptions, tests the proposal against the competition rubric, checks evidence and demo quality. Delivers testing/jury-review.md.',
    capabilities: ['workspace.read', 'artifact.write', 'evidence.record', 'handoff.create'],
    model: null,
  },
  {
    id: 'debugger', name: 'Debugger', role: 'Failure Analysis',
    description: 'On-demand root-cause analysis of actual failures with reproducible evidence. Delivers testing/failure-analysis.md.',
    capabilities: ['workspace.read', 'artifact.write', 'evidence.record', 'handoff.create'],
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
    // Phase 10: pause/resume/model changes are auditable Founder actions.
    if (status !== agent.status || model !== agent.model) {
      this.events.append('', 'agent.updated', actor,
        `Agent '${id}': status ${agent.status} → ${status}` +
        (model !== agent.model ? `, model ${agent.model ?? '(default)'} → ${model ?? '(default)'}` : ''),
        { data: { agentId: id, from: agent.status, to: status } });
    }
    return this.get(id);
  }

  // Internal — called by TaskService on status transitions.
  setCurrentTask(agentId: string, taskId: string | null): void {
    if (!this.exists(agentId) || agentId === 'human' || agentId === 'system') return;
    if (taskId) {
      this.db.prepare(`UPDATE agents SET status = 'working', current_task_id = ? WHERE id = ?`)
        .run(taskId, agentId);
    } else {
      // Clear the task link; only flip status when it was 'working' — never
      // clobber a manually set 'paused' or 'error'.
      this.db.prepare(`
        UPDATE agents SET current_task_id = NULL,
          status = CASE WHEN status = 'working' THEN 'idle' ELSE status END
        WHERE id = ?
      `).run(agentId);
    }
  }
}
