import type { FastifyInstance } from 'fastify';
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
}
