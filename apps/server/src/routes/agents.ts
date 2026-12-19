import type { FastifyInstance } from 'fastify';
import type { Services } from '../services.js';

export function registerAgentRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/agents', async () => s.agents.list());

  app.get('/api/agents/:id', async req =>
    s.agents.get((req.params as { id: string }).id));

  app.patch('/api/agents/:id', {
    schema: {
      body: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['idle', 'working', 'paused', 'error'] },
          model: { type: ['string', 'null'] },
        },
        additionalProperties: false,
      },
    },
  }, async req => s.agents.update(
    (req.params as { id: string }).id,
    req.body as { status?: 'idle' | 'working' | 'paused' | 'error'; model?: string | null },
  ));
}
