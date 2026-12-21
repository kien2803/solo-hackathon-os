// Usage ledger — the single append-only record of provider consumption.
// Blueprint V1 §3.7: track by project/agent/conversation/task/provider/
// session; record actual vs estimated vs unavailable metrics honestly; an
// estimate is never labelled actual consumption.
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  BudgetPolicy,
  MetricSource,
  UsageKind,
  UsageRecord,
} from '@shos/shared';

export interface RecordUsageInput {
  projectId?: string | null;
  agentId?: string | null;
  conversationId?: string | null;
  taskId?: string | null;
  executionSessionId?: string | null;
  provider: string;
  model?: string | null;
  kind: UsageKind;
  inputTokens?: number | null;
  outputTokens?: number | null;
  units?: number | null;
  metricSource: MetricSource;
  costEstimate?: number | null;
}

export class UsageLedger {
  constructor(private readonly db: DatabaseSync) {}

  /** Append a usage record. Rows are never mutated — corrections are new rows. */
  record(input: RecordUsageInput): UsageRecord {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO usage_records
          (id, project_id, agent_id, conversation_id, task_id, execution_session_id,
           provider, model, kind, input_tokens, output_tokens, units, metric_source,
           cost_estimate, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        input.projectId ?? null,
        input.agentId ?? null,
        input.conversationId ?? null,
        input.taskId ?? null,
        input.executionSessionId ?? null,
        input.provider,
        input.model ?? null,
        input.kind,
        input.inputTokens ?? null,
        input.outputTokens ?? null,
        input.units ?? null,
        input.metricSource,
        input.costEstimate ?? null,
        createdAt,
      );
    return {
      id,
      projectId: input.projectId ?? null,
      agentId: input.agentId ?? null,
      conversationId: input.conversationId ?? null,
      taskId: input.taskId ?? null,
      executionSessionId: input.executionSessionId ?? null,
      provider: input.provider,
      model: input.model ?? null,
      kind: input.kind,
      inputTokens: input.inputTokens ?? null,
      outputTokens: input.outputTokens ?? null,
      units: input.units ?? null,
      metricSource: input.metricSource,
      costEstimate: input.costEstimate ?? null,
      createdAt,
    };
  }

  list(filters: {
    projectId?: string;
    agentId?: string;
    provider?: string;
    limit?: number;
  }): UsageRecord[] {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filters.projectId) {
      where.push('project_id = ?');
      params.push(filters.projectId);
    }
    if (filters.agentId) {
      where.push('agent_id = ?');
      params.push(filters.agentId);
    }
    if (filters.provider) {
      where.push('provider = ?');
      params.push(filters.provider);
    }
    const sql = `SELECT * FROM usage_records${
      where.length ? ` WHERE ${where.join(' AND ')}` : ''
    } ORDER BY created_at DESC LIMIT ?`;
    params.push(filters.limit ?? 200);
    return this.db
      .prepare(sql)
      .all(...(params as never[]))
      .map((row) => mapUsage(row as Record<string, unknown>));
  }

  /** Aggregate actual consumption for a scope — used by the budget guard. */
  sum(filters: {
    projectId?: string;
    agentId?: string;
    taskId?: string;
    kind?: UsageKind;
    metricSource?: MetricSource;
  }): { tokens: number; units: number; cost: number; count: number } {
    const where: string[] = [];
    const params: unknown[] = [];
    if (filters.projectId) {
      where.push('project_id = ?');
      params.push(filters.projectId);
    }
    if (filters.agentId) {
      where.push('agent_id = ?');
      params.push(filters.agentId);
    }
    if (filters.taskId) {
      where.push('task_id = ?');
      params.push(filters.taskId);
    }
    if (filters.kind) {
      where.push('kind = ?');
      params.push(filters.kind);
    }
    // Only actuals count against a budget — estimates are advisory, and an
    // unavailable metric can never pretend to be consumption.
    where.push('metric_source = ?');
    params.push(filters.metricSource ?? 'actual');
    const row = this.db
      .prepare(
        `SELECT
           COALESCE(SUM(input_tokens), 0) + COALESCE(SUM(output_tokens), 0) AS tokens,
           COALESCE(SUM(units), 0) AS units,
           COALESCE(SUM(cost_estimate), 0) AS cost,
           COUNT(*) AS count
         FROM usage_records ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`,
      )
      .get(...(params as never[])) as Record<string, unknown>;
    return {
      tokens: Number(row.tokens ?? 0),
      units: Number(row.units ?? 0),
      cost: Number(row.cost ?? 0),
      count: Number(row.count ?? 0),
    };
  }

  listPolicies(): BudgetPolicy[] {
    return this.db
      .prepare('SELECT * FROM budget_policies ORDER BY created_at')
      .all()
      .map((row) => mapPolicy(row as Record<string, unknown>));
  }

  setPolicy(input: Omit<BudgetPolicy, 'id' | 'createdAt'>): BudgetPolicy {
    const id = randomUUID();
    const createdAt = new Date().toISOString();
    this.db
      .prepare(
        'INSERT INTO budget_policies (id, scope, scope_id, metric, max_value, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run(id, input.scope, input.scopeId, input.metric, input.maxValue, createdAt);
    return { id, ...input, createdAt };
  }

  deletePolicy(id: string): boolean {
    const res = this.db.prepare('DELETE FROM budget_policies WHERE id = ?').run(id);
    return res.changes > 0;
  }
}

export function mapUsage(r: Record<string, unknown>): UsageRecord {
  return {
    id: r.id as string,
    projectId: (r.project_id as string | null) ?? null,
    agentId: (r.agent_id as string | null) ?? null,
    conversationId: (r.conversation_id as string | null) ?? null,
    taskId: (r.task_id as string | null) ?? null,
    executionSessionId: (r.execution_session_id as string | null) ?? null,
    provider: r.provider as string,
    model: (r.model as string | null) ?? null,
    kind: r.kind as UsageKind,
    inputTokens: (r.input_tokens as number | null) ?? null,
    outputTokens: (r.output_tokens as number | null) ?? null,
    units: (r.units as number | null) ?? null,
    metricSource: r.metric_source as MetricSource,
    costEstimate: (r.cost_estimate as number | null) ?? null,
    createdAt: r.created_at as string,
  };
}

function mapPolicy(r: Record<string, unknown>): BudgetPolicy {
  return {
    id: r.id as string,
    scope: r.scope as BudgetPolicy['scope'],
    scopeId: r.scope_id as string,
    metric: r.metric as BudgetPolicy['metric'],
    maxValue: r.max_value as number,
    createdAt: r.created_at as string,
  };
}
