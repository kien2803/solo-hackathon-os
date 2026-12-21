import type { FastifyInstance } from 'fastify';
import type { Services } from '../services.js';

// Phase 2 — direct agent chat. Conversations are persistent; `say` is the
// Founder→agent turn; convert-to-task is the bridge from talk to work.
export function registerConversationRoutes(app: FastifyInstance, s: Services): void {
  app.post('/api/projects/:id/conversations', {
    schema: {
      body: {
        type: 'object',
        required: ['agentId'],
        properties: { agentId: { type: 'string' }, title: { type: 'string' } },
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    const { agentId, title } = req.body as { agentId: string; title?: string };
    reply.code(201);
    return s.conversations.create({
      projectId: (req.params as { id: string }).id, agentId, title,
    });
  });

  app.get('/api/projects/:id/conversations', async req =>
    s.conversations.list((req.params as { id: string }).id));

  app.get('/api/conversations/:id', async req => {
    const id = (req.params as { id: string }).id;
    return { conversation: s.conversations.get(id), messages: s.conversations.messages(id) };
  });

  app.post('/api/conversations/:id/messages', {
    schema: {
      body: {
        type: 'object',
        required: ['content'],
        properties: { content: { type: 'string' } },
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    reply.code(201);
    return s.conversations.say((req.params as { id: string }).id,
      (req.body as { content: string }).content, 'human');
  });

  app.post('/api/conversations/:id/convert-to-task', {
    schema: {
      body: {
        type: 'object',
        properties: { title: { type: 'string' } },
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    reply.code(201);
    return s.conversations.convertToTask((req.params as { id: string }).id,
      (req.body ?? {}) as { title?: string });
  });

  app.post('/api/conversations/:id/archive', async req =>
    s.conversations.archive((req.params as { id: string }).id));
}
