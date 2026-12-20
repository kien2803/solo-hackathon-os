import { describe, expect, it } from 'vitest';
import { deriveNextAction, findReadyTask } from './next-action';
import type { AgentTask, ApprovalRequest, Artifact } from './types';

const task = (over: Partial<AgentTask>): AgentTask => ({
  id: 't1', projectId: 'p1', title: 't', description: '', assignedAgent: 'research',
  status: 'pending', priority: 'medium', dependencies: [], acceptanceCriteria: [],
  artifacts: [], createdAt: '', updatedAt: '', ...over,
});
const approval = (status: string): ApprovalRequest =>
  ({ status } as ApprovalRequest);
const artifact = (path: string): Artifact =>
  ({ path } as Artifact);

describe('findReadyTask', () => {
  it('returns the first pending agent task whose deps are all completed', () => {
    const dep = task({ id: 'dep', status: 'completed' });
    const ready = task({ id: 'ready', dependencies: ['dep'] });
    expect(findReadyTask([dep, ready])?.id).toBe('ready');
  });

  it('skips tasks with unmet dependencies', () => {
    const dep = task({ id: 'dep', status: 'pending' });
    const blocked = task({ id: 'blocked', dependencies: ['dep'] });
    expect(findReadyTask([dep, blocked])?.id).toBe('dep'); // dep itself is ready
    expect(findReadyTask([blocked])).toBeUndefined();
  });

  it('never offers human- or system-assigned work to the agent runner', () => {
    expect(findReadyTask([task({ assignedAgent: 'human' })])).toBeUndefined();
    expect(findReadyTask([task({ assignedAgent: 'system' })])).toBeUndefined();
  });

  it('ignores tasks already past pending', () => {
    expect(findReadyTask([task({ status: 'review' })])).toBeUndefined();
    expect(findReadyTask([task({ status: 'completed' })])).toBeUndefined();
  });
});

describe('deriveNextAction — priority order', () => {
  const base = { approvals: [] as ApprovalRequest[], artifacts: [] as Artifact[] };

  it('empty project → start_workflow', () => {
    expect(deriveNextAction({ tasks: [], ...base }).kind).toBe('start_workflow');
  });

  it('pending approvals beat everything else, including failures', () => {
    const result = deriveNextAction({
      tasks: [task({ status: 'failed' }), task({})],
      approvals: [approval('pending')],
      artifacts: [],
    });
    expect(result).toMatchObject({ kind: 'review_decisions', pendingApprovals: 1, failedTasks: 1 });
  });

  it('failed tasks beat launching or running work', () => {
    const result = deriveNextAction({
      tasks: [task({ status: 'failed' }), task({})], // a ready task also exists
      ...base,
    });
    expect(result.kind).toBe('inspect_failures');
  });

  it('a ready task → run_next', () => {
    expect(deriveNextAction({ tasks: [task({})], ...base }).kind).toBe('run_next');
  });

  it('in-progress work with nothing ready → work_in_progress', () => {
    const result = deriveNextAction({
      tasks: [task({ status: 'in_progress' }), task({ dependencies: ['missing-dep'] })],
      ...base,
    });
    expect(result.kind).toBe('work_in_progress');
  });

  it('all done without a readiness report → check_readiness', () => {
    const result = deriveNextAction({
      tasks: [task({ status: 'completed' }), task({ status: 'cancelled' })],
      approvals: [], artifacts: [],
    });
    expect(result.kind).toBe('check_readiness');
  });

  it('all done with a readiness report → up_to_date', () => {
    const result = deriveNextAction({
      tasks: [task({ status: 'completed' })],
      approvals: [],
      artifacts: [artifact('submission/readiness-report.md')],
    });
    expect(result.kind).toBe('up_to_date');
  });

  it('nothing runnable but work unfinished → up_to_date', () => {
    // all pending tasks are human-assigned → no run_next, no in_progress
    const result = deriveNextAction({
      tasks: [task({ assignedAgent: 'human' })],
      approvals: [], artifacts: [],
    });
    expect(result.kind).toBe('up_to_date');
  });
});
