import { exec } from 'node:child_process';
import type { DatabaseSync } from 'node:sqlite';
import { newId, now } from '@shos/shared';
import type { ExecutionSession, ExecutionStatus, ExecPullRequest } from '@shos/shared';
import { notFound, DomainError } from './errors.js';
import type { EventLog } from './event-log.js';
import type { TaskService } from './tasks.js';
import type { ArtifactManager } from './artifacts.js';
import type { EvidenceService } from './evidence.js';
import type { ExecutionBridge } from '../runtime/exec/bridge.js';
import type { DevinBridge } from '../runtime/exec/devin.js';
import type { ExecConfig } from '../config.js';
import type { UsageLedger } from '../usage/ledger.js';
import type { BudgetGuard } from '../usage/budget-guard.js';
import { gitRemoteSlug } from './repositories.js';

interface SessionRow {
  id: string; project_id: string; task_id: string | null; agent_id: string;
  backend: string; status: string; instructions: string;
  worktree: string | null; dispatch_id: string | null;
  run_id: string | null; worktree_id: string | null;
  repo_id: string | null;
  result_summary: string; diff_summary: string;
  pull_requests: string; remote_status_detail: string;
  verify_command: string; verify_status: string; verify_output: string;
  stop_outcome: string; remote_pending: number;
  created_at: string; updated_at: string;
}

function toSession(r: SessionRow): ExecutionSession {
  return {
    id: r.id, projectId: r.project_id, taskId: r.task_id, agentId: r.agent_id,
    backend: r.backend, status: r.status as ExecutionStatus,
    instructions: r.instructions, worktree: r.worktree, dispatchId: r.dispatch_id,
    runId: r.run_id, worktreeId: r.worktree_id, repoId: r.repo_id,
    resultSummary: r.result_summary, diffSummary: r.diff_summary,
    pullRequests: (() => { try { return JSON.parse(r.pull_requests) as ExecPullRequest[]; } catch { return []; } })(),
    remoteStatusDetail: r.remote_status_detail ?? '',
    verifyCommand: r.verify_command,
    verifyStatus: r.verify_status as ExecutionSession['verifyStatus'],
    verifyOutput: r.verify_output,
    stopOutcome: r.stop_outcome as ExecutionSession['stopOutcome'],
    remotePending: r.remote_pending === 1,
    createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

const ACTIVE: ExecutionStatus[] = ['dispatched', 'running', 'awaiting_collection'];
const RESULT_PATH = (id: string) => `implementation/exec/${id}.md`;
const DIFF_PATH = (id: string) => `implementation/exec/${id}.diff`;

// Phase 10: verify runs inside a real worktree — the subprocess must not
// inherit server secrets (SHOS_*, API keys, tokens). Only the minimal
// environment a build/verify command needs is passed through.
const SECRETISH = /SHOS_|KEY|SECRET|TOKEN|PASSWORD|CREDENTIAL/i;
function sandboxEnv(): Record<string, string> {
  const keep = ['PATH', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC',
    'HOME', 'USERPROFILE', 'TEMP', 'TMP', 'TERM', 'LANG', 'LC_ALL',
    'NODE_ENV', 'CI', 'PATHEXT'];
  const env: Record<string, string> = {};
  for (const k of keep) {
    const v = process.env[k];
    if (v !== undefined) env[k] = v;
  }
  // Non-obvious vars a toolchain may need that are NOT secret-shaped.
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !SECRETISH.test(k) &&
      /^(npm_|NODE_|PYTHON|VIRTUAL_ENV|GOPATH|GOROOT|CARGO|RUST)/i.test(k)) {
      env[k] = v;
    }
  }
  return env;
}

/**
 * ExecutionService — durable handoff between a Solo Hackathon OS task and
 * an external coding agent.
 *
 * Invariants preserved here:
 * - Agents delegate through the typed `execution.delegate` tool only; the
 *   bridge is server-side, so the "no agent shell" rule holds.
 * - A collected result becomes an artifact + `unverified` evidence — the
 *   task never self-completes; the review/approval gate decides.
 * - Every state change appends an event.
 */
export class ExecutionService {
  // Wired post-construction (executions ↔ tasks cycle via services.ts).
  tasks!: TaskService;
  // Wired post-construction — project exec routing + repo isolation.
  projects!: { execBackendOf(projectId: string): string };
  repositories!: {
    resolveFor(projectId: string, repoId?: string | null):
      { id: string; kind: string; locator: string } | null;
    list(projectId: string): { id: string; kind: string; locator: string; isDefault: boolean }[];
  };

  constructor(
    private db: DatabaseSync,
    private events: EventLog,
    private artifacts: ArtifactManager,
    private evidence: EvidenceService,
    /** All configured bridges keyed by backend name — the session's own
     *  `backend` column picks the route, so a session always continues on
     *  the bridge it was dispatched through even if config changes. */
    private bridges: Map<string, ExecutionBridge>,
    private defaultBackend: string,
    private cfg: ExecConfig,
    private usage?: UsageLedger,
    private budget?: BudgetGuard,
  ) {}

  /** The bridge a session must continue on. */
  bridgeFor(session: ExecutionSession): ExecutionBridge {
    const b = this.bridges.get(session.backend);
    if (!b) {
      throw new DomainError('EXEC_BACKEND_UNAVAILABLE',
        `backend '${session.backend}' is not configured on this server`, 503);
    }
    return b;
  }

  /** The globally configured default backend — run-engine resolution falls
   *  back to it when neither the request nor the project chooses one. */
  defaultBackendName(): string {
    return this.defaultBackend;
  }

  /** Settings screen: switch the default backend without a restart —
   *  sessions already stamped keep their own backend either way. */
  setDefaultBackend(name: string): void {
    this.defaultBackend = name;
  }

  /** Whether a backend name resolves to a configured bridge — run-engine
   *  requests validate against this before dispatching. */
  hasBackend(name: string): boolean {
    return this.bridges.has(name);
  }

  list(projectId: string): ExecutionSession[] {
    const rows = this.db.prepare(
      'SELECT * FROM execution_sessions WHERE project_id = ? ORDER BY created_at DESC',
    ).all(projectId) as unknown as SessionRow[];
    return rows.map(toSession);
  }

  get(id: string): ExecutionSession {
    const row = this.db.prepare(
      'SELECT * FROM execution_sessions WHERE id = ?',
    ).get(id) as SessionRow | undefined;
    if (!row) throw notFound(`Execution session '${id}'`);
    return toSession(row);
  }

  activeForTask(taskId: string): ExecutionSession | null {
    const row = this.db.prepare(
      `SELECT * FROM execution_sessions WHERE task_id = ? AND status IN ('dispatched','running','awaiting_collection')
       ORDER BY created_at DESC LIMIT 1`,
    ).get(taskId) as SessionRow | undefined;
    return row ? toSession(row) : null;
  }

  /**
   * Create a session and dispatch it to the backend. Idempotent per task:
   * a second call while a session is still active returns that session.
   */
  async delegate(input: {
    projectId: string; taskId?: string; agentId: string;
    instructions: string; repoId?: string; backend?: string;
    confirmed?: boolean;
  }, actor: string): Promise<ExecutionSession> {
    if (!input.instructions.trim()) {
      throw new DomainError('BAD_INPUT', 'delegation instructions are required');
    }
    // Idempotency first: retrying a delegation for a task that already
    // has a live session returns that session — never a billing error.
    if (input.taskId) {
      const existing = this.activeForTask(input.taskId);
      if (existing) return existing;
    }
    // Execution routing: explicit request → project override → global
    // default. The chosen backend is stamped on the session.
    const backendName = input.backend
      ?? (this.projects.execBackendOf(input.projectId) || this.defaultBackend);
    const bridge = this.bridges.get(backendName);
    if (!bridge) {
      // An explicitly requested backend that isn't registered is a client
      // error (400); a configured default that isn't registered is a
      // server fault (503).
      if (input.backend) {
        throw new DomainError('BAD_INPUT',
          `unknown execution backend '${backendName}'`, 400);
      }
      throw new DomainError('EXEC_BACKEND_UNAVAILABLE',
        `execution backend '${backendName}' is not configured`, 503);
    }

    // Repository isolation (Phase 7): the session may only target a repo
    // the Founder registered for this project — never a raw path. A
    // backend that needs a local checkout (orca) requires one.
    // When the caller doesn't name a repo, pick a kind-compatible one
    // (devin → git_remote, orca → local_path), default first — otherwise
    // every run fails just because the default repo is the wrong kind
    // for this backend. An explicit repoId stays strictly validated.
    const repo = input.repoId
      ? this.repositories.resolveFor(input.projectId, input.repoId)
      : this.pickCompatibleRepo(input.projectId, bridge.name);
    if (bridge.name === 'orca') {
      if (!repo) {
        throw new DomainError('REPO_REQUIRED',
          'no repository registered for this project — register one before delegating to Orca workers', 400);
      }
      // Orca creates a worktree inside a local checkout — a git_remote
      // URL is not a filesystem path it can use.
      if (repo.kind !== 'local_path') {
        throw new DomainError('BAD_INPUT',
          `repo '${repo.id}' is a ${repo.kind} — Orca workers need a local_path repository`, 400);
      }
    }
    // Devin works on the repo IT was registered for: every Devin session
    // must be bound to a Founder-registered git_remote repo, normalized
    // to an owner/repo slug. A local_path is meaningless to a cloud VM —
    // never passed as a slug either.
    let repoSlug: string | null = null;
    if (bridge.name === 'devin') {
      if (!repo) {
        throw new DomainError('REPO_REQUIRED',
          'no repository registered for this project — register a git_remote ' +
          'repository (owner/repo) before delegating to Devin', 400);
      }
      if (repo.kind !== 'git_remote') {
        throw new DomainError('BAD_INPUT',
          `repo '${repo.id}' is a local_path — Devin sessions need a ` +
          `git_remote repository (register an owner/repo slug instead)`, 400);
      }
      repoSlug = gitRemoteSlug(repo.locator);
      if (!repoSlug) {
        throw new DomainError('BAD_INPUT',
          `repo locator '${repo.locator}' can't be reduced to an owner/repo slug`, 400);
      }
    }
    // Blueprint V1 §3.5 + Phase 7: EVERY real (non-demo) backend needs a
    // visible Founder confirmation — real execution is controlled, not
    // just billed execution. 'disabled' is exempt — it fails honestly at
    // dispatch (EXEC_BACKEND_UNAVAILABLE), it can never execute anything.
    if (!bridge.isDemo && backendName !== 'disabled' && !input.confirmed) {
      throw new DomainError('CONFIRMATION_REQUIRED',
        `starting a real '${backendName}' execution session requires explicit Founder confirmation`, 409);
    }
    // Multi-tier ACU check (global account + project + agent) — returns
    // the lowest headroom so the session cap can't exceed any limit that
    // applies to it.
    let acuCap: number | null = null;
    if (bridge.name === 'devin') {
      acuCap = this.budget?.checkDevinSpend({
        projectId: input.projectId, agentId: input.agentId,
        acuLimit: this.cfg.devinMaxAcu ?? undefined,
      }).acuCap ?? null;
    }
    const effectiveAcuLimit = bridge.name === 'devin'
      ? ((): number | null => {
          const caps = [acuCap, this.cfg.devinMaxAcu].filter((v): v is number => v != null);
          return caps.length ? Math.min(...caps) : null;
        })()
      : null;

    const t = now();
    const id = newId('exec');
    this.insert({
      id, projectId: input.projectId, taskId: input.taskId ?? null,
      agentId: input.agentId, backend: bridge.name, status: 'dispatched',
      instructions: input.instructions, worktree: null, dispatchId: null,
      runId: null, worktreeId: null, repoId: repo?.id ?? null,
      resultSummary: '', diffSummary: '',
      pullRequests: [], remoteStatusDetail: '',
      verifyCommand: '', verifyStatus: '', verifyOutput: '',
      stopOutcome: '', remotePending: false,
      createdAt: t, updatedAt: t,
    });
    this.events.append(input.projectId, 'execution.delegated', actor,
      `Execution session ${id} delegated to ${bridge.name}${bridge.isDemo ? ' (DEMO backend)' : ''}${repo ? ` on repo "${repo.id}"` : ''}`,
      { taskId: input.taskId ?? null, data: { sessionId: id, backend: bridge.name, repoId: repo?.id ?? null } });

    try {
      // Phase 8: hold the requested ACU cap BEFORE the first await — a
      // reservation placed after dispatch leaves a window where a
      // concurrent delegation's checkDevinSession can't see this hold
      // and both overshoot the budget. Released on dispatch failure
      // below; reconciled to actual when the session ends.
      if (bridge.name === 'devin' && effectiveAcuLimit != null) {
        this.usage?.reserve({
          projectId: input.projectId, agentId: input.agentId,
          taskId: input.taskId ?? null,
          executionSessionId: id, kind: 'devin_acu',
          units: effectiveAcuLimit, ttlMs: 6 * 60 * 60_000,
        });
      }
      const outcome = await bridge.dispatch({
        sessionId: id,
        title: input.taskId ? this.safeTaskTitle(input.taskId) : `Delegation ${id}`,
        instructions: input.instructions,
        projectDir: repo?.locator ?? '',
        repoSlug,
        // Traceability on the Devin side: a session is findable by agent,
        // project, task and repo — not just our internal session id.
        tags: [
          `agent:${input.agentId}`, `project:${input.projectId}`,
          ...(input.taskId ? [`task:${input.taskId}`] : []),
          ...(repo ? [`repo:${repo.id}`] : []),
        ],
        acuLimit: effectiveAcuLimit,
      });
      this.patch(id, {
        status: 'running',
        dispatchId: outcome.dispatchId,
        runId: outcome.runId,
        worktree: outcome.worktree,
        worktreeId: outcome.worktreeId,
      });
      // Ledger: one real session started — an actual, countable metric.
      this.usage?.record({
        projectId: input.projectId, agentId: input.agentId,
        taskId: input.taskId ?? null, executionSessionId: id,
        provider: bridge.name, kind: 'session_count',
        units: 1, metricSource: 'actual',
      });
    } catch (e) {
      // Dispatch failure is a real outcome, not a hidden one — mark the
      // session failed and surface the error to the caller.
      this.usage?.releaseForSession(id);
      this.patch(id, { status: 'failed', resultSummary: (e as Error).message });
      this.events.append(input.projectId, 'execution.dispatch_failed', actor,
        `Execution session ${id} failed to dispatch: ${(e as Error).message}`,
        { taskId: input.taskId ?? null, data: { sessionId: id } });
      throw e;
    }
    return this.get(id);
  }

  /** Ask the backend for a fresh status; returns the updated session. */
  async refresh(id: string): Promise<ExecutionSession> {
    const s = this.get(id);
    // A cancelled session is normally terminal for us — EXCEPT when its
    // stop was never confirmed (stopOutcome 'abandoned'): the remote
    // worker may still be live and accruing spend, so keep polling until
    // the backend itself reports a terminal state, then settle finally.
    if (s.status === 'cancelled') {
      if (!s.remotePending) return s;
      const next = await this.bridgeFor(s).status(s);
      if (next === 'done' || next === 'failed') {
        await this.settleAcu(s); // spend may have grown since cancel()
        this.patch(id, { remotePending: false });
        this.events.append(s.projectId, 'execution.remote_settled', 'system',
          `Cancelled session ${id} has now ended remotely — final usage settled`,
          { taskId: s.taskId, data: { sessionId: id } });
      }
      return this.get(id);
    }
    if (!ACTIVE.includes(s.status)) return s;
    const bridge = this.bridgeFor(s);
    const next = await bridge.status(s);
    if (next === 'unknown') return s;
    const mapped: ExecutionStatus =
      next === 'done' ? 'awaiting_collection'
      : next === 'failed' ? 'failed'
      : next === 'running' ? 'running' : s.status;
    if (mapped !== s.status) {
      // The async bridge call left a window — cancel() may have landed.
      // Re-check before writing so a poll never resurrects a cancelled
      // session back to 'awaiting_collection'.
      if (this.get(id).status !== s.status) return this.get(id);
      // R1: on terminal transitions, probe the backend for the remote
      // reason + any PRs produced — a failure without its 'why' forced
      // the founder to inspect Devin by hand.
      let detail = s.remoteStatusDetail;
      let prs = s.pullRequests;
      if (mapped === 'awaiting_collection' || mapped === 'failed') {
        if (bridge.remoteInfo) {
          try {
            const info = await bridge.remoteInfo(s);
            detail = info.statusDetail ?? detail;
            if (info.pullRequests?.length) prs = info.pullRequests;
          } catch { /* probe is best-effort — the status already stands */ }
        }
      }
      const why = detail ? ` — remote: ${detail}` : '';
      if (mapped === 'failed') {
        this.patch(id, {
          status: mapped, remoteStatusDetail: detail, pullRequests: prs,
          ...(s.resultSummary ? {} : { resultSummary: `remote failure${why}` }),
        });
        this.events.append(s.projectId, 'execution.failed', 'system',
          `Execution session ${id} reported failure${why}`,
          { taskId: s.taskId, data: { sessionId: id, remoteStatusDetail: detail } });
        // A failed Devin session still consumed ACUs — settle the ledger
        // now, or the spend would never be recorded.
        await this.settleAcu(s);
      } else {
        this.patch(id, {
          status: mapped, remoteStatusDetail: detail, pullRequests: prs,
        });
        if (mapped === 'awaiting_collection') {
          this.events.append(s.projectId, 'execution.result_ready', 'system',
            `Execution session ${id} finished — result ready to collect`,
            { taskId: s.taskId, data: { sessionId: id } });
          // 'done' is terminal remotely — acus_consumed is final now, so
          // settle here rather than leaking the hold until a human collects.
          await this.settleAcu(s);
        }
      }
    }
    return this.get(id);
  }

  /**
   * Pull the worker's output into the project: artifact under
   * implementation/exec/, an unverified evidence observation, and a link
   * back to the task. The task itself is untouched — review decides.
   */
  async collect(id: string, actor = 'human'): Promise<ExecutionSession> {
    const s = await this.refresh(id);
    if (s.status === 'completed') return s;
    if (s.status === 'cancelled' || s.status === 'failed') {
      throw new DomainError('EXEC_STATE',
        `session is ${s.status} — nothing to collect`, 409);
    }
    if (s.status !== 'awaiting_collection') {
      throw new DomainError('EXEC_STATE',
        `session is still ${s.status} — wait for the worker to finish`, 409);
    }

    const bridge = this.bridgeFor(s);
    const { output, diffSummary, pullRequests, diffText } = await bridge.collect(s);
    await this.settleAcu(s);
    const demoLabel = bridge.isDemo
      ? '> ⚠️ DEMO EXECUTION — simulated by the demo backend, not a real coding agent.\n\n'
      : '';
    const doc =
      `${demoLabel}# Execution result — ${s.id}\n\n` +
      `**Backend:** ${s.backend}\n` +
      `**Dispatched:** ${s.createdAt}\n` +
      (s.worktree ? `**Worktree:** ${s.worktree}\n` : '') +
      (s.taskId ? `**Task:** ${s.taskId}\n` : '') +
      `\n## Instructions\n\n${s.instructions}\n\n` +
      `## Worker output (tail)\n\n\`\`\`\n${output || '(no output captured)'}\n\`\`\`\n` +
      (diffSummary ? `\n## Diff summary\n\n\`\`\`\n${diffSummary}\n\`\`\`\n` : '');

    // Phase 9: artifact + evidence + session patch are ONE transaction —
    // a crash can never leave a session awaiting_collection with its
    // artifact already committed. On retry (same or after a failed call)
    // an existing result artifact is reused, never duplicated.
    this.db.exec('BEGIN');
    try {
      // The async bridge.collect() above left a window — a cancel() may
      // have landed. Re-check inside the transaction before writing.
      if (this.get(id).status !== 'awaiting_collection') {
        throw new DomainError('EXEC_STATE',
          `session state changed to '${this.get(id).status}' during collection`, 409);
      }
      let artifact = this.artifacts.list(s.projectId)
        .find(a => a.path === RESULT_PATH(s.id));
      if (!artifact) {
        artifact = this.artifacts.create({
          projectId: s.projectId,
          path: RESULT_PATH(s.id),
          name: `Execution result ${s.id}`,
          content: doc,
          sourceTaskId: s.taskId ?? undefined,
        }, `agent:${s.agentId}`);
        if (s.taskId) this.tasks.linkArtifact(s.taskId, artifact.id);

        // R1: the real unified diff (from `gh pr diff`) lands as its own
        // artifact — Studio's Files view + reviewers can read the actual
        // patch, not just a stat line.
        if (diffText?.trim()) {
          const diffArt = this.artifacts.create({
            projectId: s.projectId,
            path: DIFF_PATH(s.id),
            name: `Execution diff ${s.id}`,
            content: diffText,
            sourceTaskId: s.taskId ?? undefined,
          }, `agent:${s.agentId}`);
          if (s.taskId) this.tasks.linkArtifact(s.taskId, diffArt.id);
        }

        this.evidence.create({
          projectId: s.projectId,
          kind: 'observation',
          statement: `Coding agent ${bridge.isDemo ? '(DEMO) ' : ''}executed instructions "${s.instructions.slice(0, 120)}"${diffSummary ? ' with file changes' : ''}.`,
          source: `execution session ${s.id} (${s.backend})${bridge.isDemo ? ' — simulated' : ''}`,
          status: 'unverified',
          notes: 'Review the result artifact before relying on this claim.',
        }, `agent:${s.agentId}`);
      }

      this.patch(id, {
        status: 'completed', resultSummary: output.slice(0, 4_000), diffSummary,
        ...(pullRequests?.length ? { pullRequests } : {}),
      });
      this.events.append(s.projectId, 'execution.collected', actor,
        `Execution session ${id} collected → ${RESULT_PATH(id)}${bridge.isDemo ? ' [DEMO]' : ''}`,
        { taskId: s.taskId, data: { sessionId: id, artifactId: artifact.id } });
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return this.get(id);
  }

  /**
   * M12 — run one allowlisted verify command inside the session worktree.
   * The command is exact-matched against SHOS_VERIFY_CMDS; there is no
   * free-form shell. Outcome is stored on the session and mirrored into
   * evidence as an unverified benchmark.
   */
  async verify(id: string, command?: string, actor = 'human'): Promise<ExecutionSession> {
    const s = this.get(id);
    const cmd = (command ?? this.cfg.verifyCommands[0] ?? '').trim();
    if (!this.cfg.verifyCommands.includes(cmd)) {
      throw new DomainError('BAD_INPUT',
        `command not in the verify allowlist (SHOS_VERIFY_CMDS): ${cmd}`);
    }
    if (!s.worktree) {
      throw new DomainError('EXEC_STATE',
        'session has no worktree — nothing to verify in', 409);
    }

    const outcome = await new Promise<{ code: number; output: string }>((resolve) => {
      exec(cmd, { cwd: s.worktree!, timeout: this.cfg.verifyTimeoutMs,
        maxBuffer: 2 * 1024 * 1024, env: sandboxEnv() },
        (err, stdout, stderr) => {
          const code = err && typeof err.code === 'number' ? err.code : err ? 1 : 0;
          resolve({ code, output: (stdout + (stderr ? `\n${stderr}` : '')).slice(-16_000) });
        });
    });
    const passed = outcome.code === 0;
    this.patch(id, {
      verifyCommand: cmd,
      verifyStatus: passed ? 'passed' : 'failed',
      verifyOutput: outcome.output,
    });
    this.evidence.create({
      projectId: s.projectId,
      kind: 'benchmark',
      statement: `Verify "${cmd}" ${passed ? 'passed' : `failed (exit ${outcome.code})`} in worktree ${s.worktree}.`,
      source: `verify:${cmd} @ ${s.worktree}`,
      status: 'unverified',
      notes: `Session ${s.id}; output tail stored on the session.`,
    }, actor);
    this.events.append(s.projectId, 'execution.verified', actor,
      `Verify "${cmd}" → ${passed ? 'PASSED' : 'FAILED'} for session ${id}`,
      { taskId: s.taskId, data: { sessionId: id, exitCode: outcome.code } });
    return this.get(id);
  }

  async cancel(id: string, actor = 'human'): Promise<ExecutionSession> {
    const s = this.get(id);
    if (!ACTIVE.includes(s.status)) {
      throw new DomainError('EXEC_STATE', `session is already ${s.status}`, 409);
    }
    // Honest termination: 'stopped' = the backend confirmed the worker
    // died; 'abandoned' = fenced only — the remote may still be running
    // and accruing spend. Never report an unconfirmed stop as confirmed;
    // an abandoned session stays remote-pending until the backend itself
    // reaches a terminal state (refresh() re-settles any extra spend).
    const outcome = await this.bridgeFor(s).stop(s);
    // 'abandoned' = remote may still be running and accruing ACU — the
    // settle keeps a shrunk hold (cap − used-so-far) so the freed budget
    // can't be re-spent while spend may still be growing. The residual
    // hold is released when the remote settles (refresh()).
    await this.settleAcu(s, { keepHold: outcome === 'abandoned' });
    this.patch(id, {
      status: 'cancelled',
      stopOutcome: outcome,
      remotePending: outcome === 'abandoned',
    });
    this.events.append(s.projectId, 'execution.cancelled', actor,
      outcome === 'stopped'
        ? `Execution session ${id} cancelled — worker stopped`
        : `Execution session ${id} cancelled — worker abandoned (stop unconfirmed; ` +
          `remote kept under watch — usage will settle again when it actually ends)`,
      { taskId: s.taskId, data: { sessionId: id, stopOutcome: outcome } });
    return this.get(id);
  }

  /**
   * Record provider-reported consumption for a session — atomic,
   * idempotent and re-settleable:
   * - The recorded-vs-reported delta check and the reservation release
   *   run inside ONE transaction, so two concurrent settles (e.g. a
   *   run-driver refresh racing a manual collect) can never double-count
   *   and the held→used hand-off has no unaccounted window.
   * - The ledger is append-only: when the reported total later grows
   *   (an abandoned session that kept running) a DELTA row corrects it —
   *   rows are never updated or deleted.
   * - ACU is 'actual' only when Devin reports a number; otherwise a
   *   single 'unavailable' marker is recorded — never a fabricated figure.
   */
  private async settleAcu(s: ExecutionSession, opts?: { keepHold?: boolean }): Promise<void> {
    if (!this.usage || s.backend !== 'devin') return;
    // A bridge that can't report consumption yields the 'unavailable'
    // marker — settling must never fail a refresh on a bridge gap.
    const bridge = this.bridgeFor(s) as DevinBridge;
    const { acus } = typeof bridge.usage === 'function'
      ? await bridge.usage(s)
      : { acus: null };
    this.db.exec('BEGIN');
    try {
      const prior = this.db.prepare(
        `SELECT COUNT(*) AS n,
           COALESCE(SUM(CASE WHEN metric_source = 'actual' THEN units END), 0) AS actualUnits
         FROM usage_records
         WHERE execution_session_id = ? AND kind = 'devin_acu'`,
      ).get(s.id) as { n: number; actualUnits: number };
      if (acus == null) {
        if (prior.n === 0) {
          this.usage.record({
            projectId: s.projectId, agentId: s.agentId, taskId: s.taskId,
            executionSessionId: s.id,
            provider: 'devin', kind: 'devin_acu',
            units: null, metricSource: 'unavailable',
          });
        }
      } else {
        const delta = acus - prior.actualUnits;
        if (delta !== 0) {
          this.usage.record({
            projectId: s.projectId, agentId: s.agentId, taskId: s.taskId,
            executionSessionId: s.id,
            provider: 'devin', kind: 'devin_acu',
            units: delta, metricSource: 'actual',
          });
        }
      }
      if (opts?.keepHold) {
        // Remote unconfirmed: shrink the hold to the cap's un-spent
        // remainder instead of releasing — a fresh delegation must not
        // re-spend headroom a still-running remote can still consume.
        const held = (this.db.prepare(
          `SELECT COALESCE(SUM(reserved_units),0) AS units
           FROM usage_reservations WHERE execution_session_id = ?`,
        ).get(s.id) as { units: number }).units;
        this.usage.releaseForSession(s.id);
        const recordedUnits = acus ?? prior.actualUnits;
        const stillMayUse = Math.max(0, held - recordedUnits);
        if (stillMayUse > 0) {
          this.usage.reserve({
            projectId: s.projectId, agentId: s.agentId, taskId: s.taskId,
            executionSessionId: s.id, kind: 'devin_acu',
            units: stillMayUse,
            // TTL bounds crash leaks; while the session stays
            // remote-pending reservedSum exempts it anyway.
            ttlMs: 6 * 60 * 60_000,
          });
        }
      } else {
        this.usage.releaseForSession(s.id);
      }
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  /** Choose a registered repo the backend can actually use: the default
   *  when its kind matches, else the first repo of the required kind,
   *  else the default anyway so the kind check below fails loudly. */
  private pickCompatibleRepo(projectId: string, backendName: string) {
    const want = backendName === 'devin' ? 'git_remote'
      : backendName === 'orca' ? 'local_path' : null;
    const all = this.repositories.list(projectId);
    if (!want) return all.find(r => r.isDefault) ?? null;
    return all.find(r => r.isDefault && r.kind === want)
      ?? all.find(r => r.kind === want)
      ?? all.find(r => r.isDefault)
      ?? null;
  }

  private safeTaskTitle(taskId: string): string {
    try { return this.tasks.get(taskId).title; } catch { return `Task ${taskId}`; }
  }

  private insert(s: ExecutionSession): void {
    this.db.prepare(`
      INSERT INTO execution_sessions (id, project_id, task_id, agent_id, backend, status,
        instructions, worktree, dispatch_id, run_id, worktree_id, repo_id, result_summary, diff_summary,
        pull_requests, remote_status_detail,
        verify_command, verify_status, verify_output, stop_outcome, remote_pending,
        created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(s.id, s.projectId, s.taskId, s.agentId, s.backend, s.status,
      s.instructions, s.worktree, s.dispatchId, s.runId, s.worktreeId, s.repoId,
      s.resultSummary, s.diffSummary,
      JSON.stringify(s.pullRequests), s.remoteStatusDetail,
      s.verifyCommand, s.verifyStatus, s.verifyOutput, s.stopOutcome,
      s.remotePending ? 1 : 0, s.createdAt, s.updatedAt);
  }

  private patch(id: string, p: Partial<Pick<ExecutionSession,
    'status' | 'worktree' | 'dispatchId' | 'runId' | 'worktreeId' | 'repoId' |
    'resultSummary' | 'diffSummary' | 'pullRequests' | 'remoteStatusDetail' |
    'verifyCommand' | 'verifyStatus' | 'verifyOutput' |
    'stopOutcome' | 'remotePending'>>): void {
    const cur = this.get(id);
    const next = { ...cur, ...p, updatedAt: now() };
    this.db.prepare(`
      UPDATE execution_sessions SET status = ?, worktree = ?, dispatch_id = ?,
        run_id = ?, worktree_id = ?, repo_id = ?,
        result_summary = ?, diff_summary = ?, pull_requests = ?, remote_status_detail = ?,
        verify_command = ?,
        verify_status = ?, verify_output = ?, stop_outcome = ?, remote_pending = ?,
        updated_at = ?
      WHERE id = ?
    `).run(next.status, next.worktree, next.dispatchId, next.runId, next.worktreeId, next.repoId,
      next.resultSummary, next.diffSummary, JSON.stringify(next.pullRequests), next.remoteStatusDetail,
      next.verifyCommand,
      next.verifyStatus, next.verifyOutput, next.stopOutcome,
      next.remotePending ? 1 : 0,
      next.updatedAt, id);
  }
}
