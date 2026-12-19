import type { TaskStatus } from './types';

// Task status state machine — docs/architecture.md §4.
// Pure function, no I/O: independently testable, enforced again by
// TaskService on the server.

const TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  pending:        ['in_progress', 'cancelled'],
  in_progress:    ['review', 'blocked', 'failed', 'needs_approval', 'cancelled'],
  blocked:        ['pending', 'cancelled'],
  failed:         ['pending', 'cancelled'],
  // 'completed' is intentionally absent from review: the only path there is
  // ApprovalManager.decide('approved'), which uses a privileged internal
  // transition — completion is never a free status change.
  review:         ['in_progress', 'needs_approval'],
  needs_approval: ['in_progress', 'cancelled'],
  completed:      [],
  cancelled:      ['pending'],
};

export function canTransition(from: TaskStatus, to: TaskStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function allowedTransitions(from: TaskStatus): readonly TaskStatus[] {
  return TRANSITIONS[from];
}
