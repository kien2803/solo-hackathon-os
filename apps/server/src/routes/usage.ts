import type { FastifyInstance } from 'fastify';
import type { BudgetPolicy } from '@shos/shared';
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
