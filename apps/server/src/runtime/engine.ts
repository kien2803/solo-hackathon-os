import { now } from '@shos/shared';
import type { AgentRun, TraceStep } from '@shos/shared';
import { DomainError } from '../domain/errors.js';
import type { AgentRegistry } from '../domain/agents.js';
import type { ArtifactManager } from '../domain/artifacts.js';
import type { ProjectService } from '../domain/projects.js';
import type { RunService } from '../domain/runs.js';
import type { TaskService } from '../domain/tasks.js';
import type { EvidenceService } from '../domain/evidence.js';
import type { WorkspaceManager } from '../workspace/workspace.js';
import { executeTool, toolDefinitionsFor } from './tools.js';
import type { ToolResult } from './tools.js';
import { systemPromptFor } from './prompts.js';
import { buildRunContext } from './context.js';
import type { ChatMessage, LLMProvider, LLMResponse } from './providers/types.js';

// The runner only needs this slice — keeps engine independent of Services.
export interface RunnerDeps {
  agents: AgentRegistry;
  projects: ProjectService;
  tasks: TaskService;
  artifacts: ArtifactManager;
  evidence: EvidenceService;
  runs: RunService;
  workspace: WorkspaceManager;
}

// Every execution is bounded — no unbounded agent loops.
const MAX_ITERATIONS = 10;
const TIMEOUT_MS = 120_000;
const MAX_FAILED_RUNS = 3; // bounded retry: after 3 failed/timeout runs, stop

/**
 * AgentRunner — the single execution path for all agents.
 * Loop: context → LLM → tool calls (capability-gated) → observations →
 * repeat until final text or bounds. Writes a full trace + artifacts and
 * submits the task for review only when it actually produced output.
 */
export class AgentRunner {
  private active = new Set<string>(); // one run per task at a time

  constructor(
    private services: RunnerDeps,
    private provider: LLMProvider,
  ) {}

  async runTask(taskId: string, actor = 'human'): Promise<AgentRun> {
    if (this.active.has(taskId)) {
      throw new DomainError('RUN_ACTIVE', 'a run is already in progress for this task', 409);
    }
    this.active.add(taskId);
    try {
      return await this.execute(taskId, actor);
    } finally {
      this.active.delete(taskId);
    }
  }

  private async execute(taskId: string, actor: string): Promise<AgentRun> {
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
    s.runs.noteEvent(task.projectId, 'agent.run_started', `agent:${agentId}`,
      `${agent.name} started on "${task.title}" (${this.provider.name}${this.provider.isDemo ? ' — DEMO' : ''})`,
      taskId, { runId: run.id });

    const trace: { run: AgentRun; steps: TraceStep[] } = { run, steps: [] };
    const step = (kind: TraceStep['kind'], detail: Record<string, unknown>) =>
      trace.steps.push({ at: now(), kind, detail });

    let artifactsWritten = 0;
    let summary = '';
    let error = '';
    let status: AgentRun['status'] = 'completed';
    let iterations = 0;

    const tools = toolDefinitionsFor(agent);
    const ctx = buildRunContext(s, task, agent);
    ctx.availableTools = tools.map(t => t.name);
    const messages: ChatMessage[] = [
      { role: 'system', content: systemPromptFor(agentId) },
      { role: 'user', content: JSON.stringify({ context: ctx }) },
    ];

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
          relatedArtifacts: ctx.relatedArtifacts.length,
        });
        const resp = await this.generate(messages, tools);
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
          const result: ToolResult = executeTool(
            {
              services: s, projectId: task.projectId, taskId, agent,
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
        `agent:${agentId}`,
        `${agent.name} ${status} "${task.title}" — ${artifactsWritten} artifact(s), ${iterations} iteration(s)${this.provider.isDemo ? ' [DEMO]' : ''}`,
        taskId, { runId: run.id, status, artifactsWritten, iterations });

      const finalTask = s.tasks.get(taskId).status;
      if (status === 'completed' && artifactsWritten > 0 && finalTask === 'in_progress') {
        // Deliverable produced → submit for human review (opens the approval gate).
        s.tasks.transition(taskId, 'review', 'system',
          `agent run ${run.id} produced ${artifactsWritten} artifact(s)`);
      } else if ((status === 'failed' || status === 'timeout') && finalTask === 'in_progress') {
        // Failure detection: surface it on the board instead of leaving the
        // task looking like work-in-progress.
        s.tasks.transition(taskId, 'failed', 'system',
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
        if (s.tasks.get(taskId).status === 'in_progress') {
          s.tasks.transition(taskId, 'failed', 'system', 'run bookkeeping failed');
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
    tools: ReturnType<typeof toolDefinitionsFor>,
  ): Promise<LLMResponse> {
    try {
      return await this.provider.generate({ messages, tools });
    } catch (e) {
      console.error('[agent-runner] provider request failed:', e);
      throw new Error('LLM provider request failed — see server log for details');
    }
  }
}
