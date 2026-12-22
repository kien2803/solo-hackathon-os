import type { FastifyInstance } from 'fastify';
import { DomainError } from '../domain/errors.js';
import type { Services } from '../services.js';

export function registerProjectRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/projects', async () => s.projects.list());

  app.post('/api/projects', {
    schema: {
      body: {
        type: 'object', required: ['name'],
        properties: {
          name: { type: 'string', minLength: 1 },
          description: { type: 'string' },
          goal: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    reply.code(201);
    return s.projects.create(req.body as { name: string; description?: string; goal?: string });
  });

  app.get('/api/projects/:id', async req =>
    s.projects.get((req.params as { id: string }).id));

  app.patch('/api/projects/:id', {
    schema: {
      body: {
        type: 'object',
        properties: {
          name: { type: 'string', minLength: 1 },
          description: { type: 'string' },
          goal: { type: 'string' },
          status: { type: 'string', enum: ['active', 'paused', 'archived'] },
          execBackend: { type: 'string', enum: ['', 'demo', 'orca', 'devin', 'disabled'] },
          appUrl: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
  }, async req => s.projects.update(
    (req.params as { id: string }).id,
    req.body as Record<string, never>,
  ));

  app.get('/api/projects/:id/events', async req => {
    const limit = Number((req.query as { limit?: string }).limit ?? 100);
    return s.events.listForProject((req.params as { id: string }).id, limit);
  });

  // App preview — the project's own dev server, iframed on the Dashboard.
  app.get('/api/projects/:id/app', async req =>
    s.appRunner.status((req.params as { id: string }).id));

  app.post('/api/projects/:id/app/start', async req =>
    s.appRunner.start((req.params as { id: string }).id));

  app.post('/api/projects/:id/app/stop', async req =>
    s.appRunner.stop((req.params as { id: string }).id));

  // Workspace file browser
  app.get('/api/projects/:id/files', async req =>
    s.workspace.listFiles((req.params as { id: string }).id));

  app.get('/api/projects/:id/file', async req => {
    const { path } = req.query as { path?: string };
    if (!path) throw new DomainError('BAD_INPUT', 'path query param required');
    const projectId = (req.params as { id: string }).id;
    return { path, content: s.workspace.readFile(projectId, path) };
  });
}
