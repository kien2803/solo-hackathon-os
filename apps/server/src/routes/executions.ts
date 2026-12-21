import type { FastifyInstance } from 'fastify';
import { DomainError } from '../domain/errors.js';
import type { Services } from '../services.js';

// M10/M12 — execution session endpoints. Sessions are the durable record
// of task handoffs to external coding agents; all mutation routes are
// human-initiated (the agent path is the `execution.delegate` tool).
export function registerExecutionRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/projects/:id/executions', async req =>
    s.executions.list((req.params as { id: string }).id));

  // Fresh view: ask the backend for live status before answering.
  app.get('/api/executions/:id', async req =>
    s.executions.refresh((req.params as { id: string }).id));

  // Human-initiated delegation — same service the agent tool uses.
  app.post('/api/tasks/:id/delegate', {
    schema: {
      body: {
        type: 'object',
        properties: { instructions: { type: 'string' } },
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    const task = s.tasks.get((req.params as { id: string }).id); // 404
    const instructions = (req.body as { instructions?: string } | null)?.instructions?.trim()
      || `${task.title}\n\n${task.description}`.trim();
    const session = await s.executions.delegate({
      projectId: task.projectId, taskId: task.id,
      agentId: 'human', instructions,
    }, 'human');
    reply.code(201);
    return session;
  });

  // Import the worker's result: artifact + unverified evidence; the task
  // itself stays at review for the human decision.
  app.post('/api/executions/:id/collect', async (req, reply) => {
    const session = await s.executions.collect((req.params as { id: string }).id, 'human');
    reply.code(200);
    return session;
  });

  // M12 — run one allowlisted verify command in the session worktree.
  app.post('/api/executions/:id/verify', {
    schema: {
      body: {
        type: 'object',
        properties: { command: { type: 'string' } },
        additionalProperties: false,
      },
    },
  }, async req =>
    s.executions.verify(
      (req.params as { id: string }).id,
      (req.body as { command?: string } | null)?.command,
      'human',
    ));

  app.post('/api/executions/:id/cancel', async req =>
    s.executions.cancel((req.params as { id: string }).id, 'human'));

  // Surface the exec backend + verify allowlist so the UI can explain
  // what's available without leaking internals.
  app.get('/api/executions/config', async () => ({
    backend: s.bridge.name,
    demo: s.bridge.isDemo,
    verifyCommands: s.execConfig?.verifyCommands ?? [],
  }));
}
