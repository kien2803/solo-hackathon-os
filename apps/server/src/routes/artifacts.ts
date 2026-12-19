import type { FastifyInstance } from 'fastify';
import type { Services } from '../services.js';

export function registerArtifactRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/projects/:id/artifacts', async req =>
    s.artifacts.list((req.params as { id: string }).id));

  app.post('/api/projects/:id/artifacts', {
    schema: {
      body: {
        type: 'object', required: ['path'],
        properties: {
          name: { type: 'string' },
          path: { type: 'string', minLength: 1 },
          type: { type: 'string', enum: ['markdown', 'code', 'json', 'diagram', 'report', 'other'] },
          ownerAgent: { type: 'string' },
          sourceTaskId: { type: 'string' },
          content: { type: 'string' },
          status: { type: 'string', enum: ['draft', 'review', 'approved', 'archived'] },
        },
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    const projectId = (req.params as { id: string }).id;
    s.projects.get(projectId);
    reply.code(201);
    return s.artifacts.create({
      projectId, name: '', ...(req.body as object),
    } as Parameters<typeof s.artifacts.create>[0]);
  });

  app.get('/api/artifacts/:id', async req => {
    const artifact = s.artifacts.get((req.params as { id: string }).id);
    return { ...artifact, content: s.artifacts.readContent(artifact.id) };
  });

  app.get('/api/artifacts/:id/versions', async req =>
    s.artifacts.versions((req.params as { id: string }).id));

  app.put('/api/artifacts/:id/content', {
    schema: {
      body: {
        type: 'object', required: ['content'],
        properties: {
          content: { type: 'string' },
          note: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
  }, async req => {
    const { content, note } = req.body as { content: string; note?: string };
    return s.artifacts.updateContent((req.params as { id: string }).id, content, 'human', note ?? '');
  });

  app.patch('/api/artifacts/:id', {
    schema: {
      body: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['draft', 'review', 'approved', 'archived'] },
        },
        additionalProperties: false,
      },
    },
  }, async req => s.artifacts.updateStatus(
    (req.params as { id: string }).id,
    (req.body as { status: 'draft' | 'review' | 'approved' | 'archived' }).status,
  ));
}
