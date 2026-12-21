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
   * Check a pending Devin session. Devin sessions are billed in ACU, so the
   * guard applies both ACU budgets and the max-concurrent-session policy.
   */
  checkDevinSession(input: { projectId: string; acuLimit?: number }): void {
    // Max concurrent billed sessions — counts live rows in
    // execution_sessions, not the ledger (the ledger records completed spend).
    const sessionPolicies = this.policiesFor('devin_sessions');
    for (const p of sessionPolicies) {
      const active = this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM execution_sessions
           WHERE backend = 'devin' AND status IN ('dispatched', 'running', 'awaiting_collection')`,
        )
        .get() as { n: number };
      if (active.n >= p.maxValue) {
        throw new DomainError('BUDGET_EXCEEDED',
          `max concurrent Devin sessions ${active.n}/${p.maxValue}`, 429);
      }
    }

    // ACU budget — project-scoped (and unscoped) actual consumption vs
    // the request's cap.
    for (const p of [
      ...this.policiesFor('project', input.projectId),
      ...this.policiesFor('project', ''),
    ]) {
      if (p.metric !== 'acus') continue;
      const used = this.ledger.sum({
        projectId: input.projectId,
        kind: 'devin_acu',
      });
      // Phase 8: dispatched-but-unsettled sessions hold their acuLimit as
      // a reservation — concurrent delegations can't overshoot the cap.
      const held = this.ledger.reservedSum({
        projectId: input.projectId, kind: 'devin_acu',
      });
      const projected = used.units + held.units + (input.acuLimit ?? 0);
      if (projected > p.maxValue) {
        throw new DomainError('BUDGET_EXCEEDED',
          `project ACU budget ${used.units} used + ${held.units} in-flight` +
          ` + ${input.acuLimit ?? 0} requested/${p.maxValue}`, 429);
      }
    }
  }
}
