import type { FastifyInstance } from 'fastify';
import { DomainError } from '../domain/errors.js';
import type { Services } from '../services.js';
import { meteredGenerate } from '../usage/metered.js';
import { buildEvaluateMessages, parseQualityVerdict } from '../runtime/evaluate.js';

export function registerRunRoutes(app: FastifyInstance, s: Services): void {
  // Devin-agent-runtime: `engine` selects the run engine ('llm' = the
  // in-process reasoning loop for light workloads; a backend name = a real
  // external execution session — Devin when configured). Real backends
  // still need `confirmed: true`; the delegate gate enforces it.
  app.post('/api/tasks/:id/run', async (req, reply) => {
    const b = (req.body ?? {}) as { engine?: string; confirmed?: boolean; repoId?: string };
    reply.code(202);
    return s.runner.runTask((req.params as { id: string }).id, 'human', {
      engine: b.engine, confirmed: b.confirmed, repoId: b.repoId,
    });
  });

  app.get('/api/tasks/:id/runs', async req =>
    s.runs.listForTask((req.params as { id: string }).id));

  app.get('/api/projects/:id/runs', async req =>
    s.runs.listForProject((req.params as { id: string }).id));

  app.get('/api/runs/:id', async req => {
    const id = (req.params as { id: string }).id;
    const run = s.runs.get(id);
    const trace = s.runs.readTrace(id);
    return { ...run, trace: trace ? JSON.parse(trace) : null };
  });

  // M4: escalate a failed/timeout run to the Debugger with evidence attached.
  app.post('/api/runs/:id/escalate', async (req, reply) => {
    const run = s.runs.get((req.params as { id: string }).id);
    if (run.status !== 'failed' && run.status !== 'timeout') {
      throw new DomainError('NOT_FAILED', 'only failed or timeout runs can be escalated');
    }
    const task = s.tasks.get(run.taskId);
    // Idempotent: re-escalating the same run returns the existing debug task.
    const existing = s.tasks.list(run.projectId).find(t =>
      t.assignedAgent === 'debugger' && t.description.includes(run.id));
    if (existing) return existing;
    const dbg = s.tasks.create({
      projectId: run.projectId,
      title: `Debug: ${task.title}`,
      description:
        `Failure evidence from run ${run.id} on task ${task.id}.\n\n` +
        `Run status: ${run.status}\nError: ${run.error || '(none recorded)'}\n` +
        `Summary: ${run.summary || '(none)'}\n` +
        `Trace: ${run.tracePath ?? '(none)'}\nIterations: ${run.iterations}\n\n` +
        `Follow Observe → Reproduce → Diagnose → Hypothesize → Verify → Fix → Retest.`,
      assignedAgent: 'debugger',
      priority: 'high',
      acceptanceCriteria: ['root cause identified and written to testing/'],
    }, 'system');
    s.events.append(run.projectId, 'task.escalated', 'system',
      `Run ${run.id} escalated to Debugger Agent`,
      { taskId: dbg.id, data: { runId: run.id, sourceTaskId: task.id } });
    reply.code(201);
    return dbg;
  });

  // M4: request an Evaluator pass on a reviewed/completed task.
  app.post('/api/tasks/:id/evaluate', async (req, reply) => {
    const task = s.tasks.get((req.params as { id: string }).id);
    if (task.status !== 'review' && task.status !== 'completed') {
      throw new DomainError('EVAL_STATE',
        `evaluation requires a task in review or completed (now '${task.status}')`, 409);
    }
    // Idempotent: re-evaluating the same task returns the existing eval task.
    const existing = s.tasks.list(task.projectId).find(t =>
      t.assignedAgent === 'evaluator' && t.dependencies.includes(task.id));
    if (existing) return existing;
    const evalTask = s.tasks.create({
      projectId: task.projectId,
      title: `Evaluate: ${task.title}`,
      description:
        `Evaluate the deliverable of task ${task.id} against its acceptance criteria.\n\n` +
        `Criteria:\n${task.acceptanceCriteria.map(c => `- ${c}`).join('\n') || '- (none declared)'}\n\n` +
        `Base the verdict on artifacts, not on the builder's description.`,
      assignedAgent: 'evaluator',
      priority: 'medium',
      dependencies: [task.id],
      acceptanceCriteria: ['testing/ evaluation report exists with per-criterion verdicts'],
    }, 'system');
    s.events.append(task.projectId, 'evaluation.requested', 'system',
      `Evaluation requested for "${task.title}"`,
      { taskId: evalTask.id, data: { sourceTaskId: task.id } });
    reply.code(201);
    return evalTask;
  });

  // R2: synchronous Evaluator quality review — one metered call that
  // scores the artifacts a task actually produced, BEFORE the Founder
  // decides the review approval. The verdict is advisory: recorded as
  // unverified evidence + a board note, never an auto-decision.
  app.post('/api/tasks/:id/quality-review', async req => {
    const task = s.tasks.get((req.params as { id: string }).id);
    const linked = task.artifacts
      .map(id => {
        try {
          const a = s.artifacts.get(id);
          return { path: a.path, content: s.artifacts.readContent(id) };
        } catch { return null; }
      })
      .filter((a): a is { path: string; content: string } => !!a);
    if (linked.length === 0) {
      throw new DomainError('NO_ARTIFACTS',
        'quality review needs at least one linked artifact — nothing to judge', 409);
    }
    const resp = await meteredGenerate(
      { provider: s.provider, usage: s.usage, budget: s.budget },
      { projectId: task.projectId, agentId: 'agent:evaluator', taskId: task.id },
      { messages: buildEvaluateMessages(task, linked), maxTokens: 1200, priority: 'interactive' },
    );
    const verdict = parseQualityVerdict(resp.content);
    const verdictLines = verdict.criteria
      .map(c => `${c.verdict.toUpperCase()}: ${c.criterion}${c.note ? ` — ${c.note}` : ''}`)
      .join('\n');
    s.evidence.create({
      projectId: task.projectId,
      kind: 'observation',
      statement:
        `Evaluator quality review of "${task.title}" — score ${verdict.score}/5, ` +
        `recommendation: ${verdict.recommendation}.\n${verdictLines}` +
        (verdict.weaknesses.length
          ? `\nWeaknesses: ${verdict.weaknesses.join('; ')}` : ''),
      source: `quality-review:${task.id}`,
      notes: verdict.summary,
    }, 'agent:evaluator');
    s.board.post(task.projectId, 'agent', 'agent:evaluator',
      `⚖️ Quality review of "${task.title}": ${verdict.score}/5 — ${verdict.recommendation}` +
      (verdict.summary ? `\n${verdict.summary}` : ''),
      { taskId: task.id });
    s.events.append(task.projectId, 'evaluation.quality_reviewed', 'agent:evaluator',
      `Evaluator scored "${task.title}" ${verdict.score}/5 → ${verdict.recommendation}`,
      { taskId: task.id, data: { score: verdict.score, recommendation: verdict.recommendation } });
    return { task, verdict };
  });
}
