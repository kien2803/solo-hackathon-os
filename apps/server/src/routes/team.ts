import type { FastifyInstance } from 'fastify';
import { DomainError } from '../domain/errors.js';
import type { Services } from '../services.js';

// Phase 3 — team room + handoffs + Team Reporter.
export function registerTeamRoutes(app: FastifyInstance, s: Services): void {
  // Team room — chronological feed of founder posts, handoff notices,
  // event digests and reporter output.
  app.get('/api/projects/:id/team', async req =>
    s.board.list((req.params as { id: string }).id));

  // Founder posts to the room; the Reporter answers in place.
  app.post('/api/projects/:id/team/messages', {
    schema: {
      body: {
        type: 'object',
        required: ['content'],
        properties: { content: { type: 'string' }, language: { type: 'string' } },
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    const projectId = (req.params as { id: string }).id;
    s.projects.get(projectId); // 404
    const { content, language } = req.body as { content: string; language?: string };
    const trimmed = content.trim();
    if (!trimmed) throw new DomainError('BAD_INPUT', 'message content is required');
    s.board.post(projectId, 'founder', 'human', trimmed);
    const answer = await s.reporter.answer(projectId, trimmed, language ?? 'vi');
    reply.code(201);
    return answer;
  });

  // On-demand aggregated report — never per-event.
  app.post('/api/projects/:id/team/report', {
    schema: {
      body: {
        type: 'object',
        properties: { language: { type: 'string' } },
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    const projectId = (req.params as { id: string }).id;
    s.projects.get(projectId);
    const { language } = (req.body ?? {}) as { language?: string };
    reply.code(201);
    return s.reporter.report(projectId, language ?? 'vi');
  });

  // Handoffs — list/detail + Founder decision.
  app.get('/api/projects/:id/handoffs', async req =>
    s.handoffs.list((req.params as { id: string }).id));

  app.post('/api/handoffs/:id/decide', {
    schema: {
      body: {
        type: 'object',
        required: ['decision'],
        properties: {
          decision: { type: 'string', enum: ['accepted', 'rejected'] },
          createTask: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    },
  }, async req =>
    s.handoffs.decide((req.params as { id: string }).id,
      (req.body as { decision: 'accepted' | 'rejected'; createTask?: boolean }).decision,
      { createTask: !!(req.body as { createTask?: boolean }).createTask }, 'human'));
}
