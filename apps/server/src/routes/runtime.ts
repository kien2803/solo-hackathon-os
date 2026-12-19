import type { FastifyInstance } from 'fastify';
import { DomainError } from '../domain/errors.js';
import type { Services } from '../services.js';

export function registerRuntimeRoutes(app: FastifyInstance, s: Services): void {
  // M3: scaffold the Research → Architect → Builder task chain for a goal.
  app.post('/api/projects/:id/scaffold', {
    schema: {
      body: {
        type: 'object',
        properties: { goal: { type: 'string' } },
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    const projectId = (req.params as { id: string }).id;
    const project = s.projects.get(projectId); // 404 if missing
    const goal = (req.body as { goal?: string } | null)?.goal?.trim() || project.goal || 'project goal';
    const actor = 'human';

    const research = s.tasks.create({
      projectId,
      title: `Research: ${goal}`,
      description: 'Extract requirements, constraints, risks; produce research/research-report.md.',
      assignedAgent: 'research', priority: 'high',
      acceptanceCriteria: ['research/research-report.md exists with labelled assumptions'],
    }, actor);
    const architect = s.tasks.create({
      projectId,
      title: `Plan: ${goal}`,
      description: 'Read the research report; produce implementation/implementation-plan.md.',
      assignedAgent: 'architect', priority: 'high', dependencies: [research.id],
      acceptanceCriteria: ['implementation/implementation-plan.md exists'],
    }, actor);
    const builder = s.tasks.create({
      projectId,
      title: `Implement: ${goal}`,
      description: 'Follow the approved plan; produce code artifacts + implementation/reports/implementation-report.md.',
      assignedAgent: 'builder', priority: 'high', dependencies: [architect.id],
      acceptanceCriteria: ['implementation report + produced code artifacts'],
    }, actor);

    s.events.append(projectId, 'pipeline.scaffolded', actor,
      `Pipeline scaffolded for goal "${goal}"`, { data: { tasks: [research.id, architect.id, builder.id] } });
    reply.code(201);
    return [research, architect, builder];
  });

  app.get('/api/runtime/provider', async () => ({
    name: s.provider.name,
    demo: s.provider.isDemo,
    model: s.provider.model,
  }));

  app.post('/api/tasks/:id/run', async (req, reply) => {
    reply.code(202);
    return s.runner.runTask((req.params as { id: string }).id);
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
}
