import type { FastifyInstance } from 'fastify';
import { EVIDENCE_KINDS, EVIDENCE_STATUSES } from '@shos/shared';
import type { EvidenceKind, EvidenceStatus } from '@shos/shared';
import type { Services } from '../services.js';

export function registerEvidenceRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/projects/:id/evidence', async req => {
    const { id } = req.params as { id: string };
    s.projects.get(id); // 404 if missing
    const { kind, status } = req.query as { kind?: EvidenceKind; status?: EvidenceStatus };
    return s.evidence.list(id, { kind, status });
  });

  app.post('/api/projects/:id/evidence', {
    schema: {
      body: {
        type: 'object', required: ['kind', 'statement'],
        properties: {
          kind: { type: 'string', enum: [...EVIDENCE_KINDS] },
          statement: { type: 'string', minLength: 1 },
          source: { type: 'string' },
          status: { type: 'string', enum: [...EVIDENCE_STATUSES] },
          notes: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    const { id } = req.params as { id: string };
    s.projects.get(id); // 404 if missing
    const body = req.body as {
      kind: EvidenceKind; statement: string;
      source?: string; status?: EvidenceStatus; notes?: string;
    };
    reply.code(201);
    return s.evidence.create({ projectId: id, ...body });
  });

  app.patch('/api/evidence/:id', {
    schema: {
      body: {
        type: 'object',
        properties: {
          kind: { type: 'string', enum: [...EVIDENCE_KINDS] },
          statement: { type: 'string', minLength: 1 },
          source: { type: 'string' },
          status: { type: 'string', enum: [...EVIDENCE_STATUSES] },
          notes: { type: 'string' },
        },
        additionalProperties: false,
      },
    },
  }, async req => {
    const { id } = req.params as { id: string };
    return s.evidence.update(id, req.body as {
      kind?: EvidenceKind; statement?: string; source?: string;
      status?: EvidenceStatus; notes?: string;
    });
  });
}
