import type { FastifyInstance } from 'fastify';
import type { Services } from '../services.js';

export function registerMiscRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/health', async () => ({ ok: true, service: 'solo-hackathon-os' }));

  app.get('/api/projects/:id/events', async req => {
    const limit = Number((req.query as { limit?: string }).limit ?? 100);
    return s.events.listForProject((req.params as { id: string }).id, limit);
  });

  app.get('/api/projects/:id/approvals', async req => {
    const { status } = req.query as { status?: string };
    return s.approvals.list((req.params as { id: string }).id, status);
  });

  app.post('/api/approvals/:id/decide', {
    schema: {
      body: {
        type: 'object', required: ['decision'],
        properties: {
          decision: { type: 'string', enum: ['approved', 'rejected', 'changes_requested'] },
          resolution: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
  }, async req => {
    const { decision, resolution } = req.body as {
      decision: 'approved' | 'rejected' | 'changes_requested'; resolution?: string;
    };
    return s.approvals.decide((req.params as { id: string }).id, decision, resolution ?? '');
  });
}
