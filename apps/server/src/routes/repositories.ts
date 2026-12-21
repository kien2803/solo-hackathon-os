import type { FastifyInstance } from 'fastify';
import type { Services } from '../services.js';

// Phase 7 — the Project Repository Registry. Registration is a Founder
// action: agents never see this surface; delegate() takes a repo ID and
// resolves the locator server-side.
export function registerRepositoryRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/projects/:id/repositories', async req =>
    s.repositories.list((req.params as { id: string }).id));

  app.post('/api/projects/:id/repositories', {
    schema: {
      body: {
        type: 'object',
        required: ['name', 'kind', 'locator'],
        properties: {
          name: { type: 'string', minLength: 1 },
          kind: { type: 'string', enum: ['local_path', 'git_remote'] },
          locator: { type: 'string', minLength: 1 },
          isDefault: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    const projectId = (req.params as { id: string }).id;
    s.projects.get(projectId); // 404
    const b = req.body as {
      name: string; kind: 'local_path' | 'git_remote';
      locator: string; isDefault?: boolean;
    };
    reply.code(201);
    return s.repositories.register({
      projectId, name: b.name, kind: b.kind,
      locator: b.locator, isDefault: b.isDefault,
    }, 'human');
  });

  app.post('/api/repositories/:id/default', async req =>
    s.repositories.setDefault((req.params as { id: string }).id, 'human'));

  app.delete('/api/repositories/:id', async (req, reply) => {
    s.repositories.remove((req.params as { id: string }).id, 'human');
    reply.code(204);
  });
}
