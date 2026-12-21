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
  /** Phase 4: optional usage ledger — LLM calls are recorded when set. */
  usage?: UsageLedger;
  /** Phase 4: optional budget guard — checked before each LLM call. */
  budget?: BudgetGuard;
}

// Every execution is bounded — no unbounded agent loops.
const MAX_ITERATIONS = 10;
const TIMEOUT_MS = 120_000;
const MAX_FAILED_RUNS = 3; // bounded retry: after 3 failed/timeout runs, stop

interface PreparedRun {
  task: AgentTask;
  agent: Agent;
  run: AgentRun;
  messages: ChatMessage[];
  tools: ToolDefinition[];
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

  constructor(
    private services: RunnerDeps,
    private provider: LLMProvider,
  ) {}

  async runTask(taskId: string, actor = 'human'): Promise<AgentRun> {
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
      prepared = await this.prepare(taskId, actor);
    } catch (e) {
      this.active.delete(taskId);
      this.activeAgents.delete(agentId);
      throw e;
    }

    const done = this.drive(prepared)
      .catch(err => {
        // drive() finishes the run record itself; this catch guards against
        // the unexpected (never leave the task looking active).
        console.error('[agent-runner] run loop failed:', err);
      })
      .finally(() => {
        this.active.delete(taskId);
        this.activeAgents.delete(agentId);
        this.pending.delete(prepared.run.id);
      });
    this.pending.set(prepared.run.id, done.then(() => undefined));
    return prepared.run;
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
  private async prepare(taskId: string, actor: string): Promise<PreparedRun> {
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

    const run = s.runs.start({
      projectId: task.projectId, taskId, agentId,
      provider: this.provider.name, demo: this.provider.isDemo,
    });
    // Skill resolution (Phase 1): the run's prompt and tool list come from
    // the agent's assigned skill packs — effective tools = suggested ∩
    // capabilities. Resolver warnings are recorded, never silently granted.
    const resolved = s.skills.resolve(agent);
    s.runs.noteEvent(task.projectId, 'agent.run_started', `agent:${agentId}`,
      `${agent.name} started on "${task.title}" (${this.provider.name}${this.provider.isDemo ? ' — DEMO' : ''})`,
      taskId, { runId: run.id, skills: resolved.skillIds, skillWarnings: resolved.warnings });

    const tools = toolDefinitionsByName(resolved.toolNames);
    const ctx = buildRunContext(s, task, agent);
    ctx.availableTools = tools.map(t => t.name);
    const messages: ChatMessage[] = [
      { role: 'system', content: resolved.instructions },
      { role: 'user', content: JSON.stringify({ context: ctx }) },
    ];
    return { task, agent, run, messages, tools, relatedArtifacts: ctx.relatedArtifacts.length };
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
    try {
      const finished = s.runs.finish(run.id, {
        status, iterations, artifactsWritten, summary, error, tracePath,
      });

      s.runs.noteEvent(task.projectId,
        status === 'completed' ? 'agent.run_finished' : `agent.run_${status}`,
        `agent:${agent.id}`,
        `${agent.name} ${status} "${task.title}" — ${artifactsWritten} artifact(s), ${iterations} iteration(s)${this.provider.isDemo ? ' [DEMO]' : ''}`,
        task.id, { runId: run.id, status, artifactsWritten, iterations });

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
        { messages, tools },
      );
    } catch (e) {
      if (e instanceof DomainError) throw e;
      console.error('[agent-runner] provider request failed:', e);
      throw new Error('LLM provider request failed — see server log for details');
    }
  }
}
