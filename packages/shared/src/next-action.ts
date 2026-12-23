import type { AgentTask, ApprovalRequest, Artifact } from './types';

// ── Ready-task rule ─────────────────────────────────────────────────────────
// The single definition of "eligible to run" — consumed by the server's
// run-next endpoint AND the UI's next-action selector, so the two can never
// drift (previously the predicate was duplicated in both places).
// `isAgentUnavailable` lets callers exclude tasks whose assignee cannot run
// (e.g. a paused agent) without coupling this rule to the agent store.
/** The per-task eligibility predicate — exported so server-side scans
 *  (e.g. the advisor) apply the same rule run-next does. */
export function isReadyTask(
  t: AgentTask,
  byId: Map<string, AgentTask>,
  isAgentUnavailable?: (agentId: string) => boolean,
): boolean {
  return t.status === 'pending' &&
    t.assignedAgent !== 'human' && t.assignedAgent !== 'system' &&
    !(isAgentUnavailable?.(t.assignedAgent) ?? false) &&
    t.dependencies.every(d => byId.get(d)?.status === 'completed');
}

export function findReadyTask(
  tasks: AgentTask[],
  isAgentUnavailable?: (agentId: string) => boolean,
): AgentTask | undefined {
  const byId = new Map(tasks.map(t => [t.id, t]));
  return tasks.find(t => isReadyTask(t, byId, isAgentUnavailable));
}

// ── Next-action selector ────────────────────────────────────────────────────
// Pure derivation of the ONE primary action the Overview presents. Priority:
// human decisions → failures → start workflow → run next → in progress →
// readiness check → up to date. UI copy stays in the component; this module
// owns the decision order.
export type NextActionKind =
  | 'review_decisions'
  | 'inspect_failures'
  | 'start_workflow'
  | 'run_next'
  | 'work_in_progress'
  | 'check_readiness'
  | 'up_to_date';

export interface NextAction {
  kind: NextActionKind;
  pendingApprovals: number;
  failedTasks: number;
}

export function deriveNextAction(input: {
  tasks: AgentTask[];
  approvals: ApprovalRequest[];
  artifacts: Artifact[];
  isAgentUnavailable?: (agentId: string) => boolean;
}): NextAction {
  const { tasks, approvals, artifacts } = input;
  const pendingApprovals = approvals.filter(a => a.status === 'pending').length;
  const failedTasks = tasks.filter(t => t.status === 'failed').length;
  const facts = { pendingApprovals, failedTasks };

  if (pendingApprovals > 0) return { kind: 'review_decisions', ...facts };
  if (failedTasks > 0) return { kind: 'inspect_failures', ...facts };
  if (tasks.length === 0) return { kind: 'start_workflow', ...facts };
  if (findReadyTask(tasks, input.isAgentUnavailable)) return { kind: 'run_next', ...facts };
  if (tasks.some(t => t.status === 'in_progress')) return { kind: 'work_in_progress', ...facts };

  const readinessExists = artifacts.some(a => a.path === 'submission/readiness-report.md');
  if (tasks.every(t => t.status === 'completed' || t.status === 'cancelled') && !readinessExists) {
    return { kind: 'check_readiness', ...facts };
  }
  return { kind: 'up_to_date', ...facts };
}
