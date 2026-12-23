import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import type { ExecConfig } from '../../config.js';
import { DomainError } from '../../domain/errors.js';
import type { ExecutionSession, ExecPullRequest } from '@shos/shared';
import { DevinBridge } from './devin.js';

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
// - Cancellation distinguishes "confirmed stopped" from "abandoned" —
//   unconfirmed termination is never reported as confirmed.

export interface DispatchOutcome {
  dispatchId: string | null;
  /** Orca Run id (namespace/inbox the dispatch reports into). */
  runId: string | null;
  /** Filesystem path of the worker's checkout — cwd for verify commands. */
  worktree: string | null;
  /** Full `repoId::path` worktree selector, for future cleanup. */
  worktreeId: string | null;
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
  /** Pull requests the session produced (cloud backends like Devin). */
  pullRequests?: ExecPullRequest[];
  /** Full unified diff text when the backend can provide one (Devin
   *  fetches it from GitHub via `gh pr diff`). */
  diffText?: string;
}

/** Richer probe than `status()` — backends that can report *why* return
 *  the remote detail (e.g. Devin's 'suspended:out_of_quota') plus any
 *  pull requests the session has already produced. */
export interface RemoteInfo {
  statusDetail?: string;
  pullRequests?: ExecPullRequest[];
}

/** How the worker actually ended — cancel() records this honestly. */
export type StopOutcome =
  | 'stopped'    // confirmed terminated (or nothing was running)
  | 'abandoned'; // fenced, but the process may still be alive

export interface ExecutionBridge {
  name: string;
  isDemo: boolean;
  dispatch(input: {
    sessionId: string; title: string; instructions: string; projectDir: string;
    /** 'owner/repo' slug for cloud backends (Devin `repos` field). */
    repoSlug?: string | null;
    /** Traceability tags (agent/project/task) where the backend supports them. */
    tags?: string[];
    /** Per-session spend cap (Devin max_acu_limit); null = uncapped. */
    acuLimit?: number | null;
  }): Promise<DispatchOutcome>;
  status(session: ExecutionSession): Promise<BridgeSessionStatus>;
  /** Optional richer probe — remote failure reason + PRs so far. */
  remoteInfo?(session: ExecutionSession): Promise<RemoteInfo>;
  collect(session: ExecutionSession): Promise<CollectedResult>;
  stop(session: ExecutionSession): Promise<StopOutcome>;
}

// ── helpers ────────────────────────────────────────────────────────────────

interface CliResult { code: number; stdout: string; stderr: string }

/** execFile wrapper — resolves even on nonzero exit so callers can read
 *  Orca's structured failure receipts (worker-start reports `state` and
 *  residual resources in JSON before exiting 1). */
function run(bin: string, args: string[], timeoutMs: number): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err && err.code === undefined) {
          // spawn failure / timeout — no CLI output to parse
          const detail = (stderr || err.message || '').trim().slice(0, 400);
          reject(new DomainError('EXEC_BACKEND_ERROR',
            `orca command failed${detail ? `: ${detail}` : ''}`, 502));
          return;
        }
        resolve({ code: (err?.code as number) ?? 0, stdout, stderr });
      });
  });
}

/** Orca CLI envelope: {id, ok, result|error, _meta}. Unwraps `result` and
 *  surfaces the structured error when `ok` is false. */
function cliJson<T>(bin: string, args: string[], timeoutMs: number): Promise<T> {
  return run(bin, args, timeoutMs).then(r => {
    const trimmed = r.stdout.trim();
    const start = trimmed.indexOf('{');
    if (start === -1) {
      throw new DomainError('EXEC_BACKEND_ERROR',
        `orca returned no JSON payload${r.stderr ? `: ${r.stderr.slice(0, 200)}` : ''}`, 502);
    }
    let doc: { ok?: boolean; result?: T; error?: { code?: string; message?: string; data?: unknown } };
    try {
      doc = JSON.parse(trimmed.slice(start));
    } catch (e) {
      throw new DomainError('EXEC_BACKEND_ERROR',
        `orca returned malformed JSON: ${(e as Error).message}`, 502);
    }
    if (doc.ok === false) {
      const code = doc.error?.code ?? 'orca_error';
      const retry = (doc.error?.data as { orchestrationRequestId?: string } | undefined)
        ?.orchestrationRequestId;
      throw new DomainError('EXEC_BACKEND_ERROR',
        `orca ${code}: ${doc.error?.message ?? 'command failed'}` +
        (retry ? ` (retry with --retry-request ${retry})` : ''), 502);
    }
    return doc.result as T;
  });
}

function runGit(worktree: string, args: string[], timeoutMs = 15_000): Promise<CliResult> {
  return run('git', ['-C', worktree, ...args], timeoutMs);
}

// ── Orca bridge ────────────────────────────────────────────────────────────
// Verified against the live `orca orchestration` contract (v1.4.191):
//   run-create --objective            → result.run.id
//   task-create --spec --run          → result.task.id
//   worker-start --task --worktree --agent --repo --setup --run
//                                   → result.dispatchId + effects[]
//   worker-show --dispatch            → result.dispatch.status / result.worker.*
//   worker-read --dispatch            → result rows/text
//   worker-stop    — fence + confirmed stop of the supervised terminal
//   worker-abandon — fence WITHOUT claiming the process stopped
//   worker-release — post-completion terminal cleanup (settled only)

interface OrcaEffect { kind?: string; action?: string; id?: string }

interface OrcaWorkerStartResult {
  runId?: string;
  taskId?: string;
  dispatchId?: string;
  state?: string;
  stage?: string;
  failedStage?: string;
  lastError?: string;
  effects?: OrcaEffect[];
  residualResources?: OrcaEffect[];
}

function worktreeFromEffects(effects: OrcaEffect[] | undefined):
  { worktree: string | null; worktreeId: string | null } {
  const eff = (effects ?? []).find(e => e.kind === 'worktree' && e.id);
  if (!eff?.id) return { worktree: null, worktreeId: null };
  const id = eff.id; // "repoId::C:/abs/path"
  const sep = id.indexOf('::');
  return { worktree: sep >= 0 ? id.slice(sep + 2) : id, worktreeId: id };
}

export class OrcaBridge implements ExecutionBridge {
  name = 'orca';
  isDemo = false;

  constructor(private cfg: ExecConfig) {}

  private orca<T>(args: string[], timeoutMs: number): Promise<T> {
    return cliJson<T>(this.cfg.orcaBin, args, timeoutMs);
  }

  async dispatch(input: {
    sessionId: string; title: string; instructions: string; projectDir: string;
  }): Promise<DispatchOutcome> {
    const requestId = randomUUID();

    // 1) A Run is the durable namespace + coordinator inbox the worker's
    //    lifecycle messages route into. One Run per dispatch keeps each
    //    session's provenance isolated.
    const runRes = await this.orca<{ run?: { id?: string } }>([
      'orchestration', 'run-create',
      '--objective', `Solo Hackathon OS session ${input.sessionId}: ${input.title.slice(0, 120)}`,
      '--json',
    ], this.cfg.dispatchTimeoutMs);
    const runId = runRes.run?.id ?? null;
    if (!runId) {
      throw new DomainError('EXEC_BACKEND_ERROR', 'orca run-create returned no run id', 502);
    }

    // 2) Register the work item inside that Run.
    const taskRes = await this.orca<{ task?: { id?: string } }>([
      'orchestration', 'task-create',
      '--spec', input.instructions,
      '--task-title', input.title.slice(0, 80),
      '--display-name', `shos-${input.sessionId}`,
      '--run', runId,
      '--retry-request', `${requestId}:task`,
      '--json',
    ], this.cfg.dispatchTimeoutMs);
    const orcaTaskId = taskRes.task?.id;
    if (!orcaTaskId) {
      throw new DomainError('EXEC_BACKEND_ERROR', 'orca task-create returned no task id', 502);
    }

    // 3) Start a supervised coding worker in a new top-level worktree.
    //    worker-start exits 0 only for `ready`; a failed start still emits
    //    a JSON receipt (state/failedStage/residualResources) that must not
    //    be swallowed — the worktree + terminal may exist even on failure.
    const args = [
      'orchestration', 'worker-start',
      '--task', orcaTaskId,
      '--run', runId,
      '--agent', this.cfg.orcaAgent,
      '--worktree', 'new-top-level',
      '--name', `shos-exec-${input.sessionId}`,
      '--repo', `path:${input.projectDir || this.cfg.orcaRepo}`,
      '--setup', 'run',
      '--retry-request', `${requestId}:worker`,
      '--json',
    ];
    const res = await run(this.cfg.orcaBin, args, this.cfg.dispatchTimeoutMs);
    let receipt: { ok?: boolean; result?: OrcaWorkerStartResult; error?: { code?: string; message?: string } };
    try {
      const start = res.stdout.trim().indexOf('{');
      receipt = start >= 0 ? JSON.parse(res.stdout.trim().slice(start)) : {};
    } catch {
      receipt = {};
    }
    const worker = receipt.result ?? {};
    const { worktree, worktreeId } = worktreeFromEffects(
      worker.effects?.length ? worker.effects : worker.residualResources);
    if (receipt.ok === false || !worker.dispatchId || worker.state === 'failed') {
      const residuals = (worker.residualResources ?? []).length
        ? ` — residual resources: ${(worker.residualResources ?? [])
            .map(r => `${r.kind}:${r.action}`).join(', ')} (session ${input.sessionId}, dispatch ${worker.dispatchId ?? 'none'})`
        : '';
      throw new DomainError('EXEC_BACKEND_ERROR',
        `orca worker-start ${worker.state ?? receipt.error?.code ?? 'failed'}` +
        `${worker.failedStage ? ` at ${worker.failedStage}` : ''}` +
        `${worker.lastError ? `: ${worker.lastError}` : receipt.error?.message ? `: ${receipt.error.message}` : ''}` +
        residuals, 502);
    }
    return { dispatchId: worker.dispatchId, runId, worktree, worktreeId };
  }

  async status(session: ExecutionSession): Promise<BridgeSessionStatus> {
    if (!session.dispatchId) return 'unknown';
    let info: {
      dispatch?: { status?: string };
      worker?: { state?: string; stage?: string; last_error?: string };
    };
    try {
      info = await this.orca([
        'orchestration', 'worker-show', '--dispatch', session.dispatchId, '--json',
      ], this.cfg.pollTimeoutMs);
    } catch {
      return 'unknown';
    }
    const d = (info.dispatch?.status ?? '').toLowerCase();
    const w = (info.worker?.state ?? '').toLowerCase();
    if (/(completed|done|succeeded)/.test(d) || /completed/.test(w)) return 'done';
    if (/(failed|stopped|abandoned|revoked)/.test(d) || /(failed|stopped|abandoned)/.test(w)) return 'failed';
    if (/outcome_unknown/.test(d) || /outcome_unknown/.test(w)) return 'unknown';
    if (/(ready|dispatched|running|working|pending|active)/.test(d + w)) return 'running';
    return 'running';
  }

  async collect(session: ExecutionSession): Promise<CollectedResult> {
    let output = '';
    if (session.dispatchId) {
      const doc = await this.orca<{ rows?: unknown; text?: string; output?: string; source?: string }>([
        'orchestration', 'worker-read', '--dispatch', session.dispatchId,
        '--limit', '400', '--json',
      ], this.cfg.pollTimeoutMs);
      output = doc.text ?? doc.output
        ?? (Array.isArray(doc.rows) ? doc.rows.map(r => typeof r === 'string' ? r : JSON.stringify(r)).join('\n') : '')
        ?? JSON.stringify(doc);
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

    // Post-completion cleanup: release the settled worker's terminal.
    // Best-effort — a failed release must not lose the collected result.
    if (session.dispatchId) {
      try {
        await this.orca([
          'orchestration', 'worker-release', '--dispatch', session.dispatchId, '--json',
        ], this.cfg.pollTimeoutMs);
      } catch { /* worker-release after settle is cleanup, not correctness */ }
    }
    return { output, diffSummary: diffSummary.slice(-8_000) };
  }

  /**
   * Try a confirmed stop first; if Orca can't prove the terminal died,
   * fall back to fencing (abandon) — the caller records which happened,
   * so an unconfirmed termination is never reported as confirmed.
   */
  async stop(session: ExecutionSession): Promise<StopOutcome> {
    if (!session.dispatchId) return 'stopped';
    try {
      await this.orca([
        'orchestration', 'worker-stop', '--dispatch', session.dispatchId, '--json',
      ], this.cfg.pollTimeoutMs);
      return 'stopped';
    } catch {
      try {
        await this.orca([
          'orchestration', 'worker-abandon', '--dispatch', session.dispatchId, '--json',
        ], this.cfg.pollTimeoutMs);
      } catch { /* even fencing is best-effort at this point */ }
      return 'abandoned';
    }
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
    return {
      dispatchId: `demo-dispatch-${input.sessionId}`,
      runId: 'demo-run',
      worktree: null, worktreeId: null,
    };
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

  async stop(): Promise<StopOutcome> { return 'stopped'; }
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
  async stop(): Promise<StopOutcome> { return 'stopped'; }
}

/**
 * `backend` only selects the bridge CLASS — the same cfg object is shared
 * with the instance so Settings-saved credentials (mutating ExecConfig)
 * reach the bridge on its next call, without a restart.
 */
export function resolveExecutionBridge(
  cfg: ExecConfig, backend: ExecConfig['backend'] = cfg.backend,
): ExecutionBridge {
  if (backend === 'demo') return new DemoExecutionBridge();
  if (backend === 'disabled') return new DisabledExecutionBridge();
  if (backend === 'devin') {
    // Credentials are checked at dispatch time so a missing key fails as
    // EXEC_BACKEND_UNAVAILABLE rather than at boot.
    return new DevinBridge(cfg);
  }
  return new OrcaBridge(cfg);
}
