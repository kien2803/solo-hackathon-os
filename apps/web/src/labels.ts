// User-facing language layer. Two modes:
//   plain     — founder terms ("AI credits", "Ready to collect")
//   technical — domain terms as the API/DB speak them ("ACU",
//               "awaiting_collection") for operators who read code.
// The mode is a persisted UI preference; every label function reads it
// live so the whole app switches without a reload.
import { useSyncExternalStore } from 'react';
import { ApiError } from './api/client';

export type Terminology = 'plain' | 'technical';
const LS_KEY = 'shos-terminology';
let mode: Terminology = 'plain';
try {
  const v = localStorage.getItem(LS_KEY);
  if (v === 'technical' || v === 'plain') mode = v;
} catch { /* no storage — default plain */ }
const listeners = new Set<() => void>();

export function getTerminology(): Terminology { return mode; }
export function setTerminology(m: Terminology): void {
  mode = m;
  try { localStorage.setItem(LS_KEY, m); } catch { /* best effort */ }
  for (const l of listeners) l();
}
/** Subscribe at the app root so a switch re-renders every label. */
export function useTerminology(): Terminology {
  return useSyncExternalStore(
    (fn) => { listeners.add(fn); return () => { listeners.delete(fn); }; },
    getTerminology,
  );
}
const tech = () => mode === 'technical';

// ── engines / backends ────────────────────────────────────────────────
export const ENGINE_LABEL: Record<string, string> = {
  llm: 'In-app reasoning',
  devin: 'Devin (cloud AI)',
  orca: 'Local worker (Orca)',
  demo: 'Demo (simulated)',
  disabled: 'Disabled',
};
export const engineLabel = (e?: string | null): string =>
  tech() ? (e ?? 'auto') : (ENGINE_LABEL[e ?? ''] ?? (e ?? 'auto'));

// ── statuses ──────────────────────────────────────────────────────────
export const SESSION_STATUS_LABEL: Record<string, string> = {
  dispatched: 'Starting',
  running: 'Working',
  awaiting_collection: 'Ready to collect',
  completed: 'Done',
  failed: 'Failed',
  cancelled: 'Cancelled',
};
export const sessionStatusLabel = (s: string): string =>
  tech() ? s : (SESSION_STATUS_LABEL[s] ?? s);

export const RUN_STATUS_LABEL: Record<string, string> = {
  running: 'Working',
  completed: 'Done',
  failed: 'Failed',
  timeout: 'Timed out',
};
export const runStatusLabel = (s: string): string =>
  tech() ? s : (RUN_STATUS_LABEL[s] ?? s);

export const TASK_STATUS_LABEL: Record<string, string> = {
  pending: 'To do',
  in_progress: 'In progress',
  review: 'Needs your review',
  completed: 'Done',
  blocked: 'Blocked',
  failed: 'Failed',
};
export const taskStatusLabel = (s: string): string =>
  tech() ? s : (TASK_STATUS_LABEL[s] ?? s);

export const AGENT_STATUS_LABEL: Record<string, string> = {
  idle: 'Available',
  working: 'Working',
  paused: 'Paused',
  error: 'Needs attention',
};
export const agentStatusLabel = (s: string): string =>
  tech() ? s : (AGENT_STATUS_LABEL[s] ?? s);

// ── usage vocabulary ──────────────────────────────────────────────────
/** 'ACU' is a Devin billing term — plain mode calls them AI credits. */
export const creditsLabel = (): string => (tech() ? 'ACU' : 'AI credits');
export const CREDITS = 'AI credits'; // legacy — prefer creditsLabel()

export const metricSourceLabel = (s: string): string =>
  tech() ? s : (({
    actual: 'Confirmed',
    estimated: 'Estimated',
    unavailable: 'Not reported',
  })[s] ?? s);

export const usageKindLabel = (k: string): string =>
  tech() ? k : (USAGE_KIND_LABEL[k] ?? k);

export const USAGE_KIND_LABEL: Record<string, string> = {
  devin_acu: 'AI credits',
  llm_tokens: 'LLM tokens',
  session_count: 'Sessions',
};

export const APPROVAL_TYPE_LABEL: Record<string, string> = {
  task_review: 'Task review',
  plan_proposal: 'Plan proposal',
  handoff: 'Agent handoff',
};
export const approvalTypeLabel = (t: string): string =>
  tech() ? t : (APPROVAL_TYPE_LABEL[t] ?? t.replace(/_/g, ' '));

// ── next-action kinds (from deriveNextAction) ─────────────────────────
export const NEXT_ACTION_TITLE: Record<string, string> = {
  review_decisions: 'A decision is waiting for you',
  inspect_failures: 'A task needs attention',
  start_workflow: 'Start with a guided workflow',
  run_next: 'The team is ready for its next task',
  work_in_progress: 'Work is in progress',
  check_readiness: 'The planned work is complete',
  up_to_date: 'You are up to date',
};
export const nextActionTitle = (k: string): string =>
  NEXT_ACTION_TITLE[k] ?? k.replace(/_/g, ' ');

// ── errors → friendly message + what to do next ───────────────────────
const ERROR_HINT: Record<string, string> = {
  BUDGET_EXCEEDED:
    'Out of AI credits for this scope — raise the budget on the Usage page.',
  CONFIRMATION_REQUIRED:
    'Starting real AI work needs your confirmation first.',
  REPO_REQUIRED:
    'No repository registered — add one on the Dashboard so agents have code to work on.',
  AGENT_PAUSED:
    'This agent is paused — resume it in the inspector.',
  AGENT_BUSY:
    'This agent is already working — wait for the current run or cancel it.',
  EXEC_BACKEND_UNAVAILABLE:
    'That backend is not configured — check Dashboard → Execution setup.',
  RESEARCH_BLOCKED:
    'That address is private and can\'t be fetched for safety reasons.',
  CAPABILITY_DENIED:
    'This agent\'s role doesn\'t allow that action.',
  RETRY_EXHAUSTED:
    'The agent tried and kept failing — check the run details.',
  EXEC_STATE:
    'The session isn\'t in a state that allows that action.',
  BAD_INPUT: 'Something in the request wasn\'t valid.',
  NOT_FOUND: 'That item no longer exists.',
  BAD_ASSIGNEE: 'Tasks must be assigned to an agent to run.',
};

/** One line for any thrown error. Technical mode leads with the
 *  DomainError code (what the API actually returned) plus the message. */
export function friendlyError(e: unknown): string {
  if (e instanceof ApiError) {
    if (tech()) return `[${e.code}] ${e.message}`;
    const hint = ERROR_HINT[e.code];
    // Prefer the server's own readable message when it's already plain;
    // otherwise fall back to the hint for the code.
    if (hint) return e.status >= 500 ? hint : `${e.message} ${hint}`;
    return e.message;
  }
  return e instanceof Error ? e.message : String(e);
}
