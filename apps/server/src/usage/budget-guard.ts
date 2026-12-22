// Budget guard — Blueprint V1 §3.7: per-agent limits, per-task limits and a
// maximum on concurrent billed Devin sessions. The guard only ever counts
// 'actual' metrics; an estimated or unavailable figure can never silently
// exhaust (or pretend to exhaust) a budget.
import type { DatabaseSync } from 'node:sqlite';
import type { BudgetPolicy } from '@shos/shared';
import { DomainError } from '../domain/errors.js';
import type { UsageLedger } from './ledger.js';

export class BudgetGuard {
  constructor(
    private readonly ledger: UsageLedger,
    private readonly db: DatabaseSync,
  ) {}

  private policiesFor(scope: BudgetPolicy['scope'], scopeId = ''): BudgetPolicy[] {
    return this.ledger
      .listPolicies()
      .filter((p) => p.scope === scope && p.scopeId === scopeId);
  }

  /**
   * Check a pending LLM spend (agent reasoning turn, conversation, report).
   * Throws BUDGET_EXCEEDED when an applicable policy's limit is already
   * reached or would be exceeded by `upcomingUnits`.
   */
  checkLlmSpend(input: {
    projectId: string;
    agentId?: string | null;
    taskId?: string | null;
    upcomingTokens?: number;
  }): void {
    const agentPolicies = input.agentId
      ? this.policiesFor('agent', input.agentId)
      : [];
    const taskPolicies = input.taskId ? this.policiesFor('task', input.taskId) : [];
    // Project policies: scoped to this project, plus unscoped ('' = any
    // project the spend happens in).
    const projectPolicies = [
      ...this.policiesFor('project', input.projectId),
      ...this.policiesFor('project', ''),
    ];

    for (const p of [...agentPolicies, ...taskPolicies, ...projectPolicies]) {
      const scopeFilter =
        p.scope === 'agent'
          ? { agentId: p.scopeId }
          : p.scope === 'task'
            ? { taskId: p.scopeId }
            : { projectId: p.scopeId || input.projectId }; // '' = the current project
      const used = this.ledger.sum({ ...scopeFilter, kind: 'llm_tokens' });
      if (p.metric === 'total_tokens') {
        // Phase 8: in-flight calls hold reservations — count them so two
        // concurrent calls can't both pass and overshoot the budget.
        const held = this.ledger.reservedSum({ ...scopeFilter, kind: 'llm_tokens' });
        const projected = used.tokens + held.tokens + (input.upcomingTokens ?? 0);
        if (projected > p.maxValue) {
          throw new DomainError('BUDGET_EXCEEDED',
            `${p.scope} '${p.scopeId}' token budget ` +
            `${used.tokens} used + ${held.tokens} in-flight/${p.maxValue}`, 429);
        }
      } else if (p.metric === 'cost' && p.maxValue >= 0) {
        if (used.cost > p.maxValue) {
          throw new DomainError('BUDGET_EXCEEDED',
            `${p.scope} '${p.scopeId}' cost budget ${used.cost}/${p.maxValue}`, 429);
        }
      }
    }
  }

  /**
   * Check a pending Devin session against every applicable budget tier —
   * Devin sessions are billed in ACU, and all agents share one account.
   * Tiers, each counting actual spend + in-flight reservations:
   *   - global ACU:    scope 'project', scopeId '' — one account, all projects
   *   - project ACU:   scope 'project', scopeId <pid>
   *   - agent ACU:     scope 'agent',   scopeId <aid>
   *   - concurrency:   scope 'devin_sessions' — max live sessions
   * Returns the remaining ACU headroom (lowest applicable tier) so the
   * caller can clamp the session's max_acu_limit — an execution must not
   * exceed the lowest limit that applies to it. null = no ACU policy.
   */
  checkDevinSpend(input: {
    projectId: string; agentId: string; acuLimit?: number;
  }): { acuCap: number | null } {
    // Max concurrent billed sessions — counts live rows in
    // execution_sessions, not the ledger (the ledger records completed
    // spend). A cancelled-but-unconfirmed session (remote_pending) still
    // occupies a slot: the remote worker may still be running.
    const sessionPolicies = this.policiesFor('devin_sessions');
    for (const p of sessionPolicies) {
      const active = this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM execution_sessions
           WHERE backend = 'devin'
             AND (status IN ('dispatched', 'running', 'awaiting_collection')
               OR remote_pending = 1)`,
        )
        .get() as { n: number };
      if (active.n >= p.maxValue) {
        throw new DomainError('BUDGET_EXCEEDED',
          `max concurrent Devin sessions ${active.n}/${p.maxValue}`, 429);
      }
    }

    const upcoming = input.acuLimit ?? 0;
    let headroom: number | null = null;

    // Each tier: [policies, used-filter, label]. The global tier's used
    // sum is deliberately unfiltered — one Devin account funds everyone.
    const tiers: { policies: BudgetPolicy[]; filter: Record<string, string>; label: string }[] = [
      {
        policies: this.policiesFor('project', '').filter(p => p.metric === 'acus'),
        filter: {}, label: 'global',
      },
      {
        policies: this.policiesFor('project', input.projectId).filter(p => p.metric === 'acus'),
        filter: { projectId: input.projectId }, label: `project '${input.projectId}'`,
      },
      {
        policies: this.policiesFor('agent', input.agentId).filter(p => p.metric === 'acus'),
        filter: { agentId: input.agentId }, label: `agent '${input.agentId}'`,
      },
    ];
    for (const tier of tiers) {
      for (const p of tier.policies) {
        const used = this.ledger.sum({ ...tier.filter, kind: 'devin_acu' });
        const held = this.ledger.reservedSum({ ...tier.filter, kind: 'devin_acu' });
        const remaining = p.maxValue - used.units - held.units;
        // remaining <= 0 blocks even an uncapped session — with zero
        // headroom ANY ACU the session consumes exceeds the budget.
        if (remaining <= 0 || remaining < upcoming) {
          throw new DomainError('BUDGET_EXCEEDED',
            `${tier.label} ACU budget ${used.units} used + ${held.units} in-flight` +
            ` + ${upcoming} requested/${p.maxValue}`, 429);
        }
        headroom = headroom == null ? remaining : Math.min(headroom, remaining);
      }
    }
    return { acuCap: headroom };
  }
}
