import { execFile } from 'node:child_process';
import type { ExecConfig } from '../../config.js';
import { DomainError } from '../../domain/errors.js';
import type { ExecutionSession } from '@shos/shared';

// ExecutionBridge — how a task handoff reaches a real coding agent.
// The bridge is invoked by the SERVER (never by agents directly): agents
// call the typed `execution.delegate` tool, the domain service owns the
// session record, and the bridge owns the external mechanics.
//
// Honesty rules:
// - An unavailable backend fails loudly (EXEC_BACKEND_UNAVAILABLE), never
//   fabricates a result.
// - A demo bridge labels every byte it produces; nothing is written to a
//   real repo.
// - Every external command is bounded by a timeout and returns parsed
//   JSON or an error — no free-form shell strings reach the CLI.

export interface DispatchOutcome {
  dispatchId: string | null;
  worktree: string | null;
}

export type BridgeSessionStatus =
  | 'dispatched'     // handed off, no liveness signal yet
  | 'running'        // worker alive
  | 'done'           // worker finished — ready to collect
  | 'failed'         // worker died / dispatch failed
  | 'unknown';       // backend can't say — UI keeps showing last state

export interface CollectedResult {
  /** Tail of the worker transcript/output, already labelled if demo. */
  output: string;
  /** `git diff --stat` of the worktree, when available. */
  diffSummary: string;
}

export interface ExecutionBridge {
  name: string;
  isDemo: boolean;
  dispatch(input: { sessionId: string; title: string; instructions: string; projectDir: string }):
    Promise<DispatchOutcome>;
  status(session: ExecutionSession): Promise<BridgeSessionStatus>;
  collect(session: ExecutionSession): Promise<CollectedResult>;
  stop(session: ExecutionSession): Promise<void>;
}

// ── helpers ────────────────────────────────────────────────────────────────

interface CliResult { stdout: string; stderr: string }

function cli(bin: string, args: string[], timeoutMs: number): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        const detail = (stderr || err.message || '').trim().slice(0, 400);
        reject(new DomainError('EXEC_BACKEND_ERROR',
          `orca command failed${detail ? `: ${detail}` : ''}`, 502));
        return;
      }
      resolve({ stdout, stderr });
    });
  });
}

function parseJson<T>(raw: string): T {
  const trimmed = raw.trim();
  // CLI may print warnings before the JSON payload — take the last
  // balanced object-ish segment.
  const start = trimmed.indexOf('{');
  const altStart = trimmed.indexOf('[');
  const idx = start === -1 ? altStart : altStart === -1 ? start : Math.min(start, altStart);
  if (idx === -1) throw new DomainError('EXEC_BACKEND_ERROR', 'orca returned no JSON payload', 502);
  try {
    return JSON.parse(trimmed.slice(idx)) as T;
  } catch (e) {
    throw new DomainError('EXEC_BACKEND_ERROR',
      `orca returned malformed JSON: ${(e as Error).message}`, 502);
  }
}

function runGit(worktree: string, args: string[], timeoutMs = 15_000): Promise<CliResult> {
  return cli('git', ['-C', worktree, ...args], timeoutMs);
}

// ── Orca bridge ────────────────────────────────────────────────────────────
// Flow: `orchestration task-create` → `worker-start` (supervised agent in
// its own worktree) → `worker-show` for status → `worker-read` for output
// → `worker-release`/`worker-stop` for cleanup.

export class OrcaBridge implements ExecutionBridge {
  name = 'orca';
  isDemo = false;

  constructor(private cfg: ExecConfig) {}

  async dispatch(input: {
    sessionId: string; title: string; instructions: string; projectDir: string;
  }): Promise<DispatchOutcome> {
    // 1) Register the work item with the Orca orchestrator.
    const created = await cli(this.cfg.orcaBin, [
      'orchestration', 'task-create',
      '--spec', input.instructions,
      '--task-title', input.title.slice(0, 80),
      '--display-name', `shos-${input.sessionId}`,
      '--json',
    ], this.cfg.dispatchTimeoutMs);
    const task = parseJson<{ id?: string; task?: { id?: string } }>(created.stdout);
    const orcaTaskId = task.id ?? task.task?.id;
    if (!orcaTaskId) {
      throw new DomainError('EXEC_BACKEND_ERROR', 'orca task-create returned no task id', 502);
    }

    // 2) Start a supervised coding worker in a new top-level worktree of
    //    the current repo context.
    const started = await cli(this.cfg.orcaBin, [
      'orchestration', 'worker-start',
      '--task', orcaTaskId,
      '--agent', this.cfg.orcaAgent,
      '--worktree', 'new-top-level',
      '--name', `shos-exec-${input.sessionId}`,
      '--setup', 'inherit',
      '--json',
    ], this.cfg.dispatchTimeoutMs);
    const worker = parseJson<{
      dispatch?: { id?: string };
      dispatchId?: string;
      worktree?: { path?: string } | string;
    }>(started.stdout);
    const dispatchId = worker.dispatch?.id ?? worker.dispatchId ?? null;
    const worktree = typeof worker.worktree === 'string'
      ? worker.worktree
      : worker.worktree?.path ?? null;
    if (!dispatchId) {
      throw new DomainError('EXEC_BACKEND_ERROR', 'orca worker-start returned no dispatch id', 502);
    }
    return { dispatchId, worktree };
  }

  async status(session: ExecutionSession): Promise<BridgeSessionStatus> {
    if (!session.dispatchId) return 'unknown';
    let out: CliResult;
    try {
      out = await cli(this.cfg.orcaBin, [
        'orchestration', 'worker-show', '--dispatch', session.dispatchId, '--json',
      ], this.cfg.pollTimeoutMs);
    } catch {
      return 'unknown';
    }
    let info: Record<string, unknown>;
    try {
      info = parseJson<Record<string, unknown>>(out.stdout);
    } catch {
      return 'unknown';
    }
    const haystack = JSON.stringify(info).toLowerCase();
    // Orca reports task/worker state in several shapes — prefer explicit
    // fields, then fall back to keyword matching on the JSON document.
    const taskStatus = String(
      (info.task as Record<string, unknown> | undefined)?.status ?? info.status ?? '',
    ).toLowerCase();
    if (/(done|complete|success|merged)/.test(taskStatus)) return 'done';
    if (/(fail|error|abandon|stop)/.test(taskStatus)) return 'failed';
    if (/(working|running|active|dispatched|ready|busy)/.test(taskStatus)) return 'running';
    if (/"(done|completed|success)"/.test(haystack)) return 'done';
    if (/"(failed|error|stopped|abandoned)"/.test(haystack)) return 'failed';
    return 'running';
  }

  async collect(session: ExecutionSession): Promise<CollectedResult> {
    let output = '';
    if (session.dispatchId) {
      const read = await cli(this.cfg.orcaBin, [
        'orchestration', 'worker-read', '--dispatch', session.dispatchId,
        '--limit', '400', '--json',
      ], this.cfg.pollTimeoutMs);
      const doc = parseJson<{ rows?: unknown; text?: string; output?: string }>(read.stdout);
      output = doc.text ?? doc.output
        ?? (Array.isArray(doc.rows) ? doc.rows.map(r => typeof r === 'string' ? r : JSON.stringify(r)).join('\n') : '')
        ?? read.stdout;
      output = output.slice(-24_000);
    }

    let diffSummary = '';
    if (session.worktree) {
      try {
        diffSummary = (await runGit(session.worktree, ['diff', '--stat', 'HEAD'])).stdout.trim();
        if (!diffSummary) {
          // Untracked-only changes don't appear in diff --stat.
          const status = (await runGit(session.worktree, ['status', '--porcelain'])).stdout.trim();
          diffSummary = status ? `(untracked/changes)\n${status}` : '';
        }
      } catch { /* worktree may not be a git repo — diff stays empty */ }
    }
    return { output, diffSummary: diffSummary.slice(-8_000) };
  }

  async stop(session: ExecutionSession): Promise<void> {
    if (!session.dispatchId) return;
    try {
      await cli(this.cfg.orcaBin, [
        'orchestration', 'worker-stop', '--dispatch', session.dispatchId, '--json',
      ], this.cfg.pollTimeoutMs);
    } catch { /* stopping is best-effort; the session is marked cancelled anyway */ }
  }
}

// ── Demo bridge ────────────────────────────────────────────────────────────
// Simulates a coding session honestly: no repo is touched and every result
// is labelled [DEMO]. Useful for exercising the delegate→collect pipeline
// without an Orca runtime.

const DEMO_DISPATCH_MS = 2_000;

export class DemoExecutionBridge implements ExecutionBridge {
  name = 'demo';
  isDemo = true;
  private startedAt = new Map<string, number>();
  private instructions = new Map<string, string>();

  async dispatch(input: { sessionId: string; instructions: string }): Promise<DispatchOutcome> {
    this.startedAt.set(input.sessionId, Date.now());
    this.instructions.set(input.sessionId, input.instructions);
    return { dispatchId: `demo-dispatch-${input.sessionId}`, worktree: null };
  }

  async status(session: ExecutionSession): Promise<BridgeSessionStatus> {
    const t = this.startedAt.get(session.id);
    if (t === undefined) return 'unknown';
    return Date.now() - t >= DEMO_DISPATCH_MS ? 'done' : 'running';
  }

  async collect(session: ExecutionSession): Promise<CollectedResult> {
    const spec = this.instructions.get(session.id) ?? session.instructions;
    return {
      output:
        `> ⚠️ DEMO EXECUTION — produced by DemoExecutionBridge, not a real coding agent.\n` +
        `> No repository was modified. Set SHOS_EXEC_BACKEND=orca with the Orca runtime running for real results.\n\n` +
        `Simulated worker report for session ${session.id}\n` +
        `Instructions received: ${spec.slice(0, 500)}\n\n` +
        `A real worker would describe files changed, tests run and remaining gaps here.`,
      diffSummary: '',
    };
  }

  async stop(): Promise<void> { /* nothing running to stop */ }
}

// ── Disabled bridge ────────────────────────────────────────────────────────

export class DisabledExecutionBridge implements ExecutionBridge {
  name = 'disabled';
  isDemo = false;
  async dispatch(): Promise<DispatchOutcome> {
    throw new DomainError('EXEC_BACKEND_UNAVAILABLE',
      'execution backend is disabled — set SHOS_EXEC_BACKEND=orca or demo', 503);
  }
  async status(): Promise<BridgeSessionStatus> { return 'unknown'; }
  async collect(): Promise<CollectedResult> { return { output: '', diffSummary: '' }; }
  async stop(): Promise<void> { /* noop */ }
}

export function resolveExecutionBridge(cfg: ExecConfig): ExecutionBridge {
  if (cfg.backend === 'demo') return new DemoExecutionBridge();
  if (cfg.backend === 'disabled') return new DisabledExecutionBridge();
  return new OrcaBridge(cfg);
}
