import type { FastifyInstance } from 'fastify';
import { TASK_PRIORITIES, TASK_STATUSES } from '@shos/shared';
import type { TaskStatus } from '@shos/shared';
import type { Services } from '../services.js';

export function registerTaskRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/projects/:id/tasks', async req =>
    s.tasks.list((req.params as { id: string }).id));

  app.post('/api/projects/:id/tasks', {
    schema: {
      body: {
        type: 'object', required: ['title'],
        properties: {
          title: { type: 'string', minLength: 1 },
          description: { type: 'string' },
          assignedAgent: { type: 'string' },
          priority: { type: 'string', enum: TASK_PRIORITIES },
          dependencies: { type: 'array', items: { type: 'string' } },
          acceptanceCriteria: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    const projectId = (req.params as { id: string }).id;
    s.projects.get(projectId); // 404 if missing
    reply.code(201);
    return s.tasks.create({
      projectId, ...(req.body as object),
    } as Parameters<typeof s.tasks.create>[0]);
  });

  app.get('/api/tasks/:id', async req =>
    s.tasks.get((req.params as { id: string }).id));

  app.patch('/api/tasks/:id', {
    schema: {
      body: {
        type: 'object',
        properties: {
          title: { type: 'string', minLength: 1 },
          description: { type: 'string' },
          assignedAgent: { type: 'string' },
          priority: { type: 'string', enum: TASK_PRIORITIES },
          dependencies: { type: 'array', items: { type: 'string' } },
          acceptanceCriteria: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    },
  }, async req => s.tasks.update(
    (req.params as { id: string }).id,
    req.body as Record<string, never>,
  ));

  app.post('/api/tasks/:id/status', {
    schema: {
      body: {
        type: 'object', required: ['to'],
        properties: {
          to: { type: 'string', enum: TASK_STATUSES },
          note: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
  }, async req => {
    const { to, note } = req.body as { to: TaskStatus; note?: string };
    return s.tasks.transition((req.params as { id: string }).id, to, 'human', note);
  });

  app.get('/api/tasks/:id/events', async req =>
    s.events.listForTask((req.params as { id: string }).id));
}
