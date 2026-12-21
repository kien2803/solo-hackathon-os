import type { FastifyInstance } from 'fastify';
import type { AgentUsageSummary, BudgetPolicy } from '@shos/shared';
import { DomainError } from '../domain/errors.js';
import type { Services } from '../services.js';

// Blueprint V1 Phase 4 — Usage & Budget Center. Read endpoints expose the
// ledger with its metric_source labels intact (the UI shows actual /
// estimated / unavailable distinctly); policy writes are Founder actions.
export function registerUsageRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/projects/:id/usage', async req => {
    const q = (req as { query?: Record<string, string> }).query ?? {};
    return {
      records: s.usage.list({
        projectId: (req.params as { id: string }).id,
        agentId: q.agent, provider: q.provider,
        limit: q.limit ? Number(q.limit) : undefined,
      }),
      policies: s.usage.listPolicies(),
      summary: {
        llmTokens: s.usage.sum({ projectId: (req.params as { id: string }).id, kind: 'llm_tokens' }),
        devinAcus: s.usage.sum({ projectId: (req.params as { id: string }).id, kind: 'devin_acu' }),
        sessions: s.usage.sum({ projectId: (req.params as { id: string }).id, kind: 'session_count' }),
        estimated: s.usage.sum({
          projectId: (req.params as { id: string }).id, metricSource: 'estimated',
        }),
        unavailable: s.usage.sum({
          projectId: (req.params as { id: string }).id, metricSource: 'unavailable',
        }),
      },
    };
  });

  app.post('/api/usage/policies', {
    schema: {
      body: {
        type: 'object',
        required: ['scope', 'metric', 'maxValue'],
        properties: {
          scope: { type: 'string', enum: ['agent', 'task', 'project', 'devin_sessions'] },
          scopeId: { type: 'string' },
          metric: { type: 'string', enum: ['total_tokens', 'acus', 'sessions', 'cost'] },
          maxValue: { type: 'number', exclusiveMinimum: 0 },
        },
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    const b = req.body as { scope: BudgetPolicy['scope']; scopeId?: string;
      metric: BudgetPolicy['metric']; maxValue: number };
    const policy = s.usage.setPolicy({
      scope: b.scope, scopeId: b.scopeId ?? '', metric: b.metric, maxValue: b.maxValue,
    });
    // Phase 10: budget changes gate real spend — auditable.
    s.events.append(b.scopeId ?? '', 'budget.policy_set', 'human',
      `Budget policy ${policy.id}: ${b.scope}${b.scopeId ? ` '${b.scopeId}'` : ''} ${b.metric} ≤ ${b.maxValue}`,
      { data: { policyId: policy.id } });
    reply.code(201);
    return policy;
  });

  // Devin-agent-runtime — per-agent ACU allocation view: what each agent
  // was budgeted (Founder policy), has actually consumed (provider-
  // confirmed), holds in reservations, and has left. Distinct from the
  // Devin account's real quota, which the API does not expose.
  app.get('/api/usage/agents', async req => {
    const projectId = (req as { query?: Record<string, string> }).query?.project;
    const acuPolicies = s.usage.listPolicies()
      .filter(p => p.scope === 'agent' && p.metric === 'acus');
    return s.agents.list().map((a): AgentUsageSummary => {
      const allocated = acuPolicies
        .filter(p => p.scopeId === a.id)
        .reduce((n, p) => n + p.maxValue, 0);
      const used = s.usage.sum({
        agentId: a.id, kind: 'devin_acu',
        ...(projectId ? { projectId } : {}),
      });
      const held = s.usage.reservedSum({
        agentId: a.id, kind: 'devin_acu',
        ...(projectId ? { projectId } : {}),
      });
      const activeSessions = (s.db.prepare(
        `SELECT COUNT(*) AS n FROM execution_sessions
         WHERE agent_id = ? AND backend = 'devin'
           AND status IN ('dispatched','running','awaiting_collection')
           ${projectId ? 'AND project_id = ?' : ''}`,
      ).get(...(projectId ? [a.id, projectId] : [a.id])) as { n: number }).n;
      const taskStats = s.db.prepare(
        `SELECT status, COUNT(*) AS n FROM tasks
         WHERE assigned_agent = ?
           ${projectId ? 'AND project_id = ?' : ''}
         GROUP BY status`,
      ).all(...(projectId ? [a.id, projectId] : [a.id])) as { status: string; n: number }[];
      const count = (st: string) => taskStats.find(t => t.status === st)?.n ?? 0;
      return {
        agentId: a.id, agentName: a.name,
        allocatedAcu: allocated > 0 ? allocated : null,
        usedAcu: used.units, reservedAcu: held.units,
        remainingAcu: allocated > 0 ? allocated - used.units - held.units : null,
        activeSessions,
        tasks: {
          completed: count('completed'),
          failed: count('failed'),
          running: count('in_progress'),
        },
      };
    });
  });

  // Account-vs-internal quota honesty: the Devin API (v3, verified
  // against docs.devin.ai) exposes session-level acus_consumed but NO
  // org/workspace quota endpoint — we must not fabricate one. Internal
  // allocation is what Solo Hackathon OS hands out on top of the shared
  // account; the account line stays 'unavailable' until the API offers it.
  app.get('/api/usage/devin', async () => ({
    configured: Boolean(s.execConfig.devinApiKey && s.execConfig.devinOrgId),
    account: {
      source: 'unavailable' as const,
      note: 'The Devin API does not expose account/workspace ACU quota — ' +
        'internal allocations below are enforced locally against shared account spend.',
      consumedUnits: s.usage.sum({ kind: 'devin_acu' }).units,
      heldUnits: s.usage.reservedSum({ kind: 'devin_acu' }).units,
    },
    internal: {
      globalBudget: s.usage.listPolicies()
        .filter(p => p.scope === 'project' && p.scopeId === '' && p.metric === 'acus')
        .reduce((n, p) => n + p.maxValue, 0) || null,
      sessionCap: s.execConfig.devinMaxAcu,
      concurrencyLimit: s.usage.listPolicies()
        .filter(p => p.scope === 'devin_sessions')
        .reduce((n, p) => n + p.maxValue, 0) || null,
    },
  }));

  app.delete('/api/usage/policies/:id', async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!s.usage.deletePolicy(id)) {
      throw new DomainError('NOT_FOUND', 'budget policy not found', 404);
    }
    s.events.append('', 'budget.policy_deleted', 'human',
      `Budget policy ${id} deleted`, { data: { policyId: id } });
    reply.code(204);
  });
}
