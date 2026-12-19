import { describe, it, expect } from 'vitest';
import { canTransition, allowedTransitions } from './status-machine';
import { TASK_STATUSES } from './types';

describe('task status machine', () => {
  it('covers every status in the transition table', () => {
    for (const s of TASK_STATUSES) {
      expect(allowedTransitions(s)).toBeDefined();
    }
  });

  it('follows the main lifecycle pending → in_progress → review', () => {
    expect(canTransition('pending', 'in_progress')).toBe(true);
    expect(canTransition('in_progress', 'review')).toBe(true);
  });

  it('review cannot self-complete — completion requires ApprovalManager.decide', () => {
    expect(canTransition('review', 'completed')).toBe(false);
    expect(allowedTransitions('review')).toEqual(['in_progress', 'needs_approval']);
  });

  it('rejects skipping review', () => {
    expect(canTransition('pending', 'review')).toBe(false);
    expect(canTransition('in_progress', 'completed')).toBe(false);
    expect(canTransition('pending', 'completed')).toBe(false);
  });

  it('completed is terminal — no self-certification, no reopen', () => {
    expect(allowedTransitions('completed')).toHaveLength(0);
    expect(canTransition('completed', 'in_progress')).toBe(false);
  });

  it('failed only retries via pending or cancels', () => {
    expect(canTransition('failed', 'pending')).toBe(true);
    expect(canTransition('failed', 'cancelled')).toBe(true);
    expect(canTransition('failed', 'in_progress')).toBe(false);
    expect(canTransition('failed', 'completed')).toBe(false);
  });

  it('blocked returns to pending, never jumps forward', () => {
    expect(canTransition('blocked', 'pending')).toBe(true);
    expect(canTransition('blocked', 'review')).toBe(false);
    expect(canTransition('blocked', 'completed')).toBe(false);
  });

  it('needs_approval resolves back to in_progress or cancelled', () => {
    expect(canTransition('needs_approval', 'in_progress')).toBe(true);
    expect(canTransition('needs_approval', 'cancelled')).toBe(true);
    expect(canTransition('needs_approval', 'completed')).toBe(false);
  });

  it('cancelled can only reopen to pending', () => {
    expect(allowedTransitions('cancelled')).toEqual(['pending']);
  });
});
