import { now } from '@shos/shared';
import type { AgentRun, AgentTask, Agent, TraceStep } from '@shos/shared';
import type { ChatMessage } from './providers/types.js';
import { DomainError } from '../domain/errors.js';
import type { AgentRegistry } from '../domain/agents.js';
import type { ArtifactManager } from '../domain/artifacts.js';
import type { ExecutionService } from '../domain/executions.js';
import type { ProjectService } from '../domain/projects.js';
import type { RunService } from '../domain/runs.js';
import type { TaskService } from '../domain/tasks.js';
import type { EvidenceService } from '../domain/evidence.js';
import type { WorkspaceManager } from '../workspace/workspace.js';
import type { ResearchProvider } from './research.js';
import type { SkillResolver } from '../skills/resolver.js';
import type { HandoffService } from '../team/handoffs.js';
import type { TeamBoard } from '../team/board.js';
import type { UsageLedger } from '../usage/ledger.js';
import type { BudgetGuard } from '../usage/budget-guard.js';
import { meteredGenerate } from '../usage/metered.js';
import { executeTool, toolDefinitionsByName } from './tools.js';
import type { ToolResult } from './tools.js';
import { buildRunContext } from './context.js';
import type { LLMProvider, LLMResponse } from './providers/types.js';
import type { ToolDefinition } from './providers/types.js';

// The runner only needs this slice — keeps engine independent of Services.
export interface RunnerDeps {
  agents: AgentRegistry;
  projects: ProjectService;
  tasks: TaskService;
  artifacts: ArtifactManager;
  evidence: EvidenceService;
  executions: ExecutionService;
  runs: RunService;
  workspace: WorkspaceManager;
  research: ResearchProvider;
  skills: SkillResolver;
  handoffs: HandoffService;
  /** Devin-agent-runtime: the team room — backend-run settle messages are
   *  posted in founder language (ACU used / budget left). */
  board?: TeamBoard;
  /** Phase 4: optional usage ledger — LLM calls are recorded when set. */
  usage?: UsageLedger;
  /** Phase 4: optional budget guard — checked before each LLM call. */
  budget?: BudgetGuard;
  /** Devin-agent-runtime: exec defaults for backend-driven runs —
   *  the default backend resolves the run engine, timeouts bound the
   *  session poll loop. */
  exec?: { backend: string; pollTimeoutMs: number; runTimeoutMs: number };
}

// Every execution is bounded — no unbounded agent loops.
const MAX_ITERATIONS = 10;
const TIMEOUT_MS = 120_000;
const MAX_FAILED_RUNS = 3; // bounded retry: after 3 failed/timeout runs, stop

interface PreparedRun {
  task: AgentTask;
  agent: Agent;
  run: AgentRun;
  engine: string;
  messages: ChatMessage[];
  tools: ToolDefinition[];
  /** Session prompt for backend engines — skill instructions + task
   *  context carry the agent's identity into the external worker. */
  backendInstructions?: string;
  relatedArtifacts: number;
}

/**
 * AgentRunner — the single execution path for all agents.
 * Loop: context → LLM → tool calls (capability-gated) → observations →
 * repeat until final text or bounds. Writes a full trace + artifacts and
 * submits the task for review only when it actually produced output.
 *
 * M9.1: `runTask` returns as soon as the run is recorded — the loop is
 * driven in the background. Callers poll `runs.get(run.id)` (or
 * `waitForRun` in tests) for the terminal state.
 */
export class AgentRunner {
  private active = new Set<string>(); // one run per task at a time
  private activeAgents = new Set<string>(); // Phase 9: one run per agent too
  private pending = new Map<string, Promise<void>>(); // runId → loop done
  /** Set on shutdown — loops exit quietly instead of throwing against a
   *  closing DB. Rows stay 'running': a restarted instance re-attaches
   *  them via resumeDetached() / reconcileOnBoot(). */
  private stopped = false;

  constructor(
    private services: RunnerDeps,
    private provider: LLMProvider,
  ) {}

  /** Graceful shutdown — called from the app's onClose hook. */
  stop(): void { this.stopped = true; }

  async runTask(taskId: string, actor = 'human',
    opts: { engine?: string; confirmed?: boolean; repoId?: string } = {},
  ): Promise<AgentRun> {
    if (this.active.has(taskId)) {
      throw new DomainError('RUN_ACTIVE', 'a run is already in progress for this task', 409);
    }
    const agentId = this.services.tasks.get(taskId).assignedAgent;
    if (this.activeAgents.has(agentId)) {
      throw new DomainError('AGENT_BUSY',
        `agent '${agentId}' already has a run in progress`, 409);
    }
    this.active.add(taskId);
    this.activeAgents.add(agentId);

    let prepared: PreparedRun;
    try {
      const task = this.services.tasks.get(taskId);
      const engine = this.resolveEngine(task.projectId, opts.engine);
      prepared = await this.prepare(taskId, actor, engine);
    } catch (e) {
      this.active.delete(taskId);
      this.activeAgents.delete(agentId);
      throw e;
    }

    const done = (prepared.engine === 'llm' ? this.drive(prepared) : this.driveBackend(prepared, opts))
      .catch(err => {
        // drive() finishes the run record itself; this catch guards against
        // the unexpected (never leave the task looking active). Quiet on
        // shutdown — a closing DB is the loop's exit signal, not a failure.
        if (!this.stopped) console.error('[agent-runner] run loop failed:', err);
      })
      .finally(() => {
        this.active.delete(taskId);
        this.activeAgents.delete(agentId);
        this.pending.delete(prepared.run.id);
      });
    this.pending.set(prepared.run.id, done.then(() => undefined));
    return prepared.run;
  }

  /**
   * Which engine drives a run: explicit request → project exec backend →
   * global default. 'devin' (or any registered backend) drives an external
   * execution session; 'llm' is the in-process reasoning loop for light
   * workloads. Never silently substitutes — a requested engine that isn't
   * available fails loudly.
   */
  private resolveEngine(projectId: string, explicit?: string): string {
    if (explicit) {
      if (explicit !== 'llm' && !this.services.executions.hasBackend(explicit)) {
        throw new DomainError('BAD_INPUT', `unknown run engine '${explicit}'`, 400);
      }
      return explicit;
    }
    const backend = this.services.projects.execBackendOf(projectId)
      || this.services.executions.defaultBackendName();
    // Only REAL backends auto-promote to the run engine — 'demo'/'disabled'
    // keep the LLM loop, so Demo Mode stays the honestly-labelled
    // demo-provider simulation (the demo bridge is for delegate flows).
    // A project/global backend that isn't registered falls back to 'llm'
    // rather than 500-ing every run — the delegate path still reports
    // BACKEND_NOT_CONFIGURED when that backend is invoked directly.
    if (backend === 'demo' || backend === 'disabled' || !backend) return 'llm';
    return this.services.executions.hasBackend(backend) ? backend : 'llm';
  }

  /** Re-attach drivers for runs whose execution session outlived a restart —
   *  called once by services.ts after wiring. The session lives externally;
   *  the run just resumes polling/collecting. */
  resumeDetached(): void {
    for (const run of this.services.runs.listRunningLinked()) {
      try {
        const task = this.services.tasks.get(run.taskId);
        const agent = this.services.agents.get(run.agentId);
        if (this.active.has(task.id) || this.activeAgents.has(agent.id)) {
          // Another driver already holds this task/agent — never leave a
          // 'running' zombie row; the session can still be collected by hand.
          this.services.runs.finish(run.id, {
            status: 'failed', iterations: 0, artifactsWritten: 0,
            error: 'detached run skipped on boot — agent already held by another run',
          });
          continue;
        }
        this.active.add(task.id);
        this.activeAgents.add(agent.id);
        const prepared: PreparedRun = {
          task, agent, run, engine: run.engine,
          messages: [], tools: [], relatedArtifacts: 0,
        };
        const trace: { run: AgentRun; steps: TraceStep[] } = { run, steps: [] };
        const step = (kind: TraceStep['kind'], detail: Record<string, unknown>) =>
          trace.steps.push({ at: now(), kind, detail });
        const done = this.driveSession(prepared, run.executionSessionId!, trace, step)
          .catch(err => {
            if (!this.stopped) console.error('[agent-runner] detached run loop failed:', err);
          })
          .finally(() => {
            this.active.delete(task.id);
            this.activeAgents.delete(agent.id);
            this.pending.delete(run.id);
          });
        this.pending.set(run.id, done.then(() => undefined));
      } catch (e) {
        // A bad row (e.g. deleted task) must not kill resumption of the rest —
        // fail just that run honestly.
        try {
          this.services.runs.finish(run.id, {
            status: 'failed', iterations: 0, artifactsWritten: 0,
            error: `detached resume failed: ${(e as Error).message}`,
          });
        } catch { /* best effort */ }
      }
    }
  }

  /** Test/diagnostic helper — resolves once the loop finished. */
  async waitForRun(runId: string): Promise<AgentRun> {
    await this.pending.get(runId);
    return this.services.runs.get(runId);
  }

  isTaskActive(taskId: string): boolean {
    return this.active.has(taskId);
  }

  // ── prepare: all prechecks + run record, synchronous path ──────────────
  private async prepare(taskId: string, actor: string, engine: string): Promise<PreparedRun> {
    const s = this.services;
    const task = s.tasks.get(taskId);
    const agentId = task.assignedAgent;
    if (agentId === 'human' || agentId === 'system') {
      throw new DomainError('BAD_ASSIGNEE', 'task is not assigned to an agent');
    }
    const agent = s.agents.get(agentId); // 404 if unknown
    if (agent.status === 'paused') {
      throw new DomainError('AGENT_PAUSED',
        `agent '${agentId}' is paused — resume it before running`, 409);
    }

    // Bounded retry: a failed task may be retried until the failure cap.
    if (task.status === 'failed') {
      const failedCount = s.runs.listForTask(taskId)
        .filter(r => r.status === 'failed' || r.status === 'timeout').length;
      if (failedCount >= MAX_FAILED_RUNS) {
        throw new DomainError('RETRY_EXHAUSTED',
          `task failed ${failedCount} times — escalate to the debugger instead`, 409);
      }
      s.tasks.transition(taskId, 'pending', actor, `retry ${failedCount + 1}/${MAX_FAILED_RUNS}`);
    }
    if (s.tasks.get(taskId).status === 'pending') {
      s.tasks.transition(taskId, 'in_progress', actor, 'agent run started');
    }
    if (s.tasks.get(taskId).status !== 'in_progress') {
      throw new DomainError(
        'RUN_STATE',
        `agent can only run on an in_progress task (now '${s.tasks.get(taskId).status}')`,
        409,
      );
    }

    // The run record honestly labels its engine: 'llm' = in-process
    // reasoning loop; a backend name = an external execution session.
    const run = s.runs.start({
      projectId: task.projectId, taskId, agentId,
      provider: engine === 'llm' ? this.provider.name : engine,
      demo: engine === 'llm' ? this.provider.isDemo : engine === 'demo',
      engine,
    });
    try {
      return await this.prepareResolved(task, agent, run, engine);
    } catch (e) {
      // The run row exists — anything failing below (skill resolution,
      // context build) must not leave it 'running' forever.
      try {
        s.runs.finish(run.id, {
          status: 'failed', iterations: 0, artifactsWritten: 0,
          error: `run preparation failed: ${(e as Error).message}`,
        });
        if (s.tasks.get(taskId).status === 'in_progress') {
          s.tasks.transition(taskId, 'failed', 'system',
            `run preparation failed: ${(e as Error).message}`);
        }
      } catch { /* best effort — the thrown error still surfaces */ }
      throw e;
    }
  }

  /** Everything after the run record exists — separated so prepare() can
   *  fail the run honestly when any step throws. */
  private async prepareResolved(
    task: AgentTask, agent: Agent, run: AgentRun, engine: string,
  ): Promise<PreparedRun> {
    const s = this.services;
    const taskId = task.id;
    const agentId = agent.id;
    // Skill resolution (Phase 1): the run's prompt and tool list come from
    // the agent's assigned skill packs — effective tools = suggested ∩
    // capabilities. Resolver warnings are recorded, never silently granted.
    const resolved = s.skills.resolve(agent);
    const engineLabel = engine === 'llm'
      ? `${this.provider.name}${this.provider.isDemo ? ' — DEMO' : ''}`
      : `${engine} execution${engine === 'demo' ? ' — DEMO' : ''}`;
    s.runs.noteEvent(task.projectId, 'agent.run_started', `agent:${agentId}`,
      `${agent.name} started on "${task.title}" (${engineLabel})`,
      taskId, { runId: run.id, engine, skills: resolved.skillIds, skillWarnings: resolved.warnings });

    const tools = toolDefinitionsByName(resolved.toolNames);
    const ctx = buildRunContext(s, task, agent);
    ctx.availableTools = tools.map(t => t.name);
    if (engine === 'llm') {
      const messages: ChatMessage[] = [
        { role: 'system', content: resolved.instructions },
        { role: 'user', content: JSON.stringify({ context: ctx }) },
      ];
      return { task, agent, run, engine, messages, tools, relatedArtifacts: ctx.relatedArtifacts.length };
    }
    // Backend engine — the agent's identity (role, skill instructions,
    // task + project context) travels into the external session's prompt.
    // Agents are not interchangeable personas: each session is seeded
    // with this agent's own pack.
    const backendInstructions = [
      resolved.instructions,
      '',
      '---',
      '',
      `You are ${agent.name} — ${agent.role} — acting as agent '${agent.id}' of the Solo Hackathon OS team, working through a ${engine} execution session.`,
      'Do real work on the bound repository and report concrete results.',
      '',
      '## Task',
      task.title,
      '',
      task.description,
      '',
      '## Acceptance criteria',
      ...(task.acceptanceCriteria.length ? task.acceptanceCriteria.map(c => `- ${c}`) : ['- (none declared)']),
      '',
      '## Context',
      '```json',
      JSON.stringify(ctx, null, 2).slice(0, 24_000),
      '```',
    ].join('\n');
    return {
      task, agent, run, engine, messages: [], tools: [],
      backendInstructions, relatedArtifacts: ctx.relatedArtifacts.length,
    };
  }

  // ── drive: the bounded loop + all bookkeeping ───────────────────────────
  private async drive(prepared: PreparedRun): Promise<AgentRun> {
    const s = this.services;
    const { task, agent, run, messages, tools } = prepared;

    const trace: { run: AgentRun; steps: TraceStep[] } = { run, steps: [] };
    const step = (kind: TraceStep['kind'], detail: Record<string, unknown>) =>
      trace.steps.push({ at: now(), kind, detail });

    let artifactsWritten = 0;
    let summary = '';
    let error = '';
    let status: AgentRun['status'] = 'completed';
    let iterations = 0;

    const deadline = Date.now() + TIMEOUT_MS;
    try {
      while (iterations < MAX_ITERATIONS) {
        if (this.stopped) return run; // quiet exit — DB may already be closing
        if (Date.now() > deadline) {
          status = 'timeout';
          step('error', { reason: 'timeout', elapsedMs: TIMEOUT_MS });
          break;
        }
        iterations++;
        step('llm_call', {
          iteration: iterations, messageCount: messages.length,
          relatedArtifacts: prepared.relatedArtifacts,
        });
        // Phase 8: one metered path for every LLM call — budget check,
        // in-flight reservation, reconcile to actual usage on return.
        const resp = await this.generate(messages, tools, {
          projectId: task.projectId, agentId: agent.id, taskId: task.id,
        });
        step('llm_response', {
          iteration: iterations,
          toolCalls: resp.toolCalls.map(t => t.name),
          usage: resp.usage ?? null,
          contentPreview: resp.content.slice(0, 200),
        });
        messages.push({ role: 'assistant', content: resp.content, toolCalls: resp.toolCalls });

        if (resp.toolCalls.length === 0) {
          summary = resp.content;
          step('final', { summary: resp.content.slice(0, 500) });
          break;
        }

        for (const call of resp.toolCalls) {
          step('tool_call', { iteration: iterations, tool: call.name, args: call.arguments });
          const result: ToolResult = await executeTool(
            {
              services: s, projectId: task.projectId, taskId: task.id, agent,
              onArtifactWritten: () => artifactsWritten++,
              // Skill/tool isolation: only the resolved (offered) names may
              // run — a hallucinated call can't widen into capability-held
              // but unoffered tools.
              allowedTools: new Set(prepared.tools.map(t => t.name)),
            },
            call.name, call.arguments,
          );
          step('tool_result', { tool: call.name, ok: result.ok, error: result.error ?? null });
          messages.push({
            role: 'tool', toolCallId: call.id,
            content: JSON.stringify(result),
          });
        }
      }
      if (iterations >= MAX_ITERATIONS && status === 'completed' && !summary) {
        status = 'failed';
        error = `exceeded ${MAX_ITERATIONS} iterations`;
        step('error', { reason: 'max_iterations' });
      }
    } catch (e) {
      status = 'failed';
      error = (e as Error).message;
      step('error', { reason: 'exception', message: error });
    }

    const tracePath = s.runs.writeTrace(run, trace);
    return this.finalize(prepared, trace, {
      status, iterations, artifactsWritten, summary, error, tracePath,
    });
  }

  // ── backend-driven run (devin-agent-runtime) ────────────────────────────
  // A real execution task: delegate → poll the external session → collect →
  // the same review gate every engine answers to. The agent's identity and
  // skill context were already baked into the session prompt in prepare().
  private async driveBackend(
    prepared: PreparedRun,
    opts: { confirmed?: boolean; repoId?: string },
  ): Promise<AgentRun> {
    const s = this.services;
    const { task, agent, run } = prepared;
    const trace: { run: AgentRun; steps: TraceStep[] } = { run, steps: [] };
    const step = (kind: TraceStep['kind'], detail: Record<string, unknown>) =>
      trace.steps.push({ at: now(), kind, detail });
    step('tool_call', { tool: 'execution.delegate', backend: prepared.engine });
    let session;
    try {
      session = await s.executions.delegate({
        projectId: task.projectId, taskId: task.id, agentId: agent.id,
        instructions: prepared.backendInstructions ?? `${task.title}\n\n${task.description}`,
        repoId: opts.repoId, backend: prepared.engine,
        confirmed: opts.confirmed ?? false,
      }, `agent:${agent.id}`);
    } catch (e) {
      // Dispatch refused or failed — an honest failure. NEVER silently
      // falls back to the LLM or demo engine.
      step('error', { reason: 'dispatch_failed', message: (e as Error).message });
      const tracePath = s.runs.writeTrace(run, trace);
      return this.finalize(prepared, trace, {
        status: 'failed', iterations: 1, artifactsWritten: 0,
        summary: '', error: (e as Error).message, tracePath,
      });
    }
    s.runs.linkSession(run.id, session.id);
    // Keep the in-memory run in sync — finalize() reads executionSessionId
    // off this object for the ACU settle note; the DB link alone isn't enough.
    run.executionSessionId = session.id;
    step('tool_result', { tool: 'execution.delegate', sessionId: session.id });
    return this.driveSession(prepared, session.id, trace, step);
  }

  /** Poll a dispatched session to terminal, collect it, finish the run. */
  private async driveSession(
    prepared: PreparedRun, sessionId: string,
    trace: { run: AgentRun; steps: TraceStep[] },
    step: (kind: TraceStep['kind'], detail: Record<string, unknown>) => void,
  ): Promise<AgentRun> {
    const s = this.services;
    const { task, run } = prepared;
    const pollMs = Math.min(s.exec?.pollTimeoutMs ?? 15_000, 5_000);
    const deadline = Date.now() + (s.exec?.runTimeoutMs ?? 30 * 60_000);
    let status: AgentRun['status'] = 'completed';
    let summary = ''; let error = ''; let artifactsWritten = 0;
    let session = s.executions.get(sessionId);
    // Polling/collecting must fail honestly: a thrown refresh() or
    // collect() ends the run through the same gate as a clean finish —
    // never leaves 'running' rows stranded until the next restart.
    try {
      while (session.status === 'dispatched' || session.status === 'running') {
        // Shutdown: exit without finalizing — the run row stays 'running'
        // so a restarted instance re-attaches via resumeDetached(). A
        // 'failed' write here would orphan the live remote session.
        if (this.stopped) {
          step('error', { reason: 'runner_stopped', sessionId });
          return run;
        }
        if (Date.now() > deadline) {
          status = 'timeout';
          error = `backend session did not settle inside the run timeout — ` +
            `the session itself is still '${session.status}' and can be collected manually`;
          step('error', { reason: 'session_timeout', sessionId });
          break;
        }
        await new Promise(r => setTimeout(r, pollMs));
        session = await s.executions.refresh(sessionId);
      }
      if (session.status === 'awaiting_collection') {
        step('tool_call', { tool: 'execution.collect', sessionId });
        session = await s.executions.collect(sessionId, 'system');
        artifactsWritten = s.artifacts.list(task.projectId)
          .some(a => a.path === `implementation/exec/${sessionId}.md`) ? 1 : 0;
      }
    } catch (e) {
      status = 'failed';
      error = `backend poll failed: ${(e as Error).message} — ` +
        `the session itself is '${session.status}' and can be retried manually`;
      step('error', { reason: 'session_poll_error', sessionId, message: (e as Error).message });
    }
    if (status !== 'timeout' && status !== 'failed') {
      if (session.status === 'completed') {
        summary = session.resultSummary.slice(0, 2_000)
          || `${prepared.engine} session ${sessionId} completed`;
        step('final', { sessionId, summary: summary.slice(0, 500) });
      } else {
        status = 'failed';
        error = session.resultSummary
          || `${prepared.engine} session ${sessionId} ended '${session.status}'`;
        step('error', { reason: `session_${session.status}`, sessionId });
      }
    }
    const tracePath = s.runs.writeTrace(run, trace);
    return this.finalize(prepared, trace, {
      status, iterations: 1, artifactsWritten, summary, error, tracePath,
    });
  }

  // ── shared finish bookkeeping — every engine ends through the same gate ──
  private finalize(prepared: PreparedRun, trace: { run: AgentRun; steps: TraceStep[] }, r: {
    status: AgentRun['status']; iterations: number; artifactsWritten: number;
    summary: string; error: string; tracePath: string | null;
  }): AgentRun {
    const s = this.services;
    const { task, agent, run } = prepared;
    const { status, iterations, artifactsWritten, summary, error, tracePath } = r;
    void trace;
    try {
      const finished = s.runs.finish(run.id, {
        status, iterations, artifactsWritten, summary, error, tracePath,
      });

      s.runs.noteEvent(task.projectId,
        status === 'completed' ? 'agent.run_finished' : `agent.run_${status}`,
        `agent:${agent.id}`,
        `${agent.name} ${status} "${task.title}" — ${artifactsWritten} artifact(s), ${iterations} iteration(s) [${run.engine}${run.demo ? ', DEMO' : ''}]`,
        task.id, { runId: run.id, status, artifactsWritten, iterations, engine: run.engine });

      // Devin-agent-runtime §6: backend runs report to the team room in
      // founder language — ACU confirmed by the provider, budget left,
      // honest failure. LLM-loop runs stay quiet (chat is their channel).
      if (run.engine !== 'llm' && s.board) {
        try {
          // count>0 = provider actually confirmed spend; count=0 means no
          // confirmed figure exists — never report "confirmed 0 ACU".
          const acuRows = run.executionSessionId
            ? s.usage?.sum({ executionSessionId: run.executionSessionId, kind: 'devin_acu' })
            : null;
          const sessionAcu = acuRows && acuRows.count > 0 ? acuRows.units : null;
          // The canonical account view — same numbers the budget guard
          // enforces (cross-project used/held against the agent budget).
          const account = s.usage?.acuAccount(agent.id);
          const allocated = account?.allocated ?? 0;
          const remaining = account?.remaining ?? null;
          const acuNote = sessionAcu != null
            ? ` Devin confirmed ${sessionAcu} ACU used` +
              (remaining != null ? ` — ${remaining} ACU left in this agent's budget.` : '.')
            : ' No ACU usage was confirmed.';
          const ending = status === 'timeout'
            ? 'timed out — the session may still be live in Studio for manual collect'
            : `ended in '${status}'`;
          const content = status === 'completed'
            ? `${agent.name} finished "${task.title}" via ${run.engine}.${acuNote}`
            : `${agent.name} didn't finish "${task.title}" — ` +
              `the ${run.engine} run ${ending}.${acuNote}` +
              ' Any reserved budget not confirmed used was released.';
          s.board.post(task.projectId, 'event', `agent:${agent.id}`, content,
            { runId: run.id, sessionId: run.executionSessionId ?? undefined, taskId: task.id });
        } catch { /* board notice is best-effort, never fails the run */ }
      }

      const finalTask = s.tasks.get(task.id).status;
      if (status === 'completed' && artifactsWritten > 0 && finalTask === 'in_progress') {
        // Deliverable produced → submit for human review (opens the approval gate).
        s.tasks.transition(task.id, 'review', 'system',
          `agent run ${run.id} produced ${artifactsWritten} artifact(s)`);
      } else if ((status === 'failed' || status === 'timeout') && finalTask === 'in_progress') {
        // Failure detection: surface it on the board instead of leaving the
        // task looking like work-in-progress.
        s.tasks.transition(task.id, 'failed', 'system',
          `agent run ${run.id} ${status}: ${error || 'no artifact produced'}`);
      }
      return finished;
    } catch (e) {
      // Bookkeeping failed (e.g. DB error) — best effort: never leave the
      // task 'in_progress' or the run 'running' forever.
      try {
        s.runs.finish(run.id, {
          status: 'failed', iterations, artifactsWritten,
          error: `run bookkeeping failed: ${(e as Error).message}`,
        });
      } catch { /* best effort */ }
      try {
        if (s.tasks.get(task.id).status === 'in_progress') {
          s.tasks.transition(task.id, 'failed', 'system', 'run bookkeeping failed');
        }
      } catch { /* best effort */ }
      throw e;
    }
  }

  // Provider errors can embed upstream request/account details. The run
  // record (DB, events, UI) gets a generic message; the raw error goes to
  // the server log where it belongs.
  private async generate(
    messages: ChatMessage[],
    tools: ToolDefinition[],
    scope: { projectId: string; agentId: string; taskId: string },
  ): Promise<LLMResponse> {
    try {
      return await meteredGenerate(
        { provider: this.provider, usage: this.services.usage, budget: this.services.budget },
        scope,
        // Tool-loop turns need completion headroom for JSON arguments,
        // but a runaway loop should never be allowed to ramble uncapped.
        { messages, tools, maxTokens: 1024 },
      );
    } catch (e) {
      if (e instanceof DomainError) throw e;
      console.error('[agent-runner] provider request failed:', e);
      throw new Error('LLM provider request failed — see server log for details');
    }
  }
}
