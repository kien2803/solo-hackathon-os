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

  // Human-initiated delegation — same service the agent tool uses. For
  // billed backends (`devin`) the body must carry `confirmed: true` —
  // the visible execution confirmation the blueprint requires.
  app.post('/api/tasks/:id/delegate', {
    schema: {
      body: {
        type: 'object',
        properties: {
          instructions: { type: 'string' },
          repoId: { type: 'string' },
          backend: { type: 'string', enum: ['demo', 'orca', 'devin', 'disabled'] },
          confirmed: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    const task = s.tasks.get((req.params as { id: string }).id); // 404
    const body = req.body as {
      instructions?: string; repoId?: string; backend?: string; confirmed?: boolean;
    } | null;
    const instructions = body?.instructions?.trim()
      || `${task.title}\n\n${task.description}`.trim();
    const session = await s.executions.delegate({
      projectId: task.projectId, taskId: task.id,
      agentId: 'human', instructions, repoId: body?.repoId,
      backend: body?.backend, confirmed: body?.confirmed === true,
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

  // R3: the real unified diff collected for this session (gh pr diff →
  // implementation/exec/<id>.diff artifact). 404 until a diff exists —
  // honest absence, not an empty fake.
  app.get('/api/executions/:id/diff', async req => {
    const session = s.executions.get((req.params as { id: string }).id);
    const path = `implementation/exec/${session.id}.diff`;
    try {
      const content = s.workspace.readFile(session.projectId, path);
      return { path, content };
    } catch {
      throw new DomainError('NOT_FOUND',
        `no diff artifact for session ${session.id} — collect it first`, 404);
    }
  });

  // Follow-up instruction into a live Devin session (billed backend only —
  // other bridges reject with a clear error).
  app.post('/api/executions/:id/message', {
    schema: {
      body: {
        type: 'object',
        required: ['message'],
        properties: { message: { type: 'string', minLength: 1 } },
        additionalProperties: false,
      },
    },
  }, async req => {
    const session = s.executions.get((req.params as { id: string }).id);
    // Route to the bridge the session was dispatched on — not the
    // configured default, which may have changed since.
    const bridge = s.executions.bridgeFor(session);
    if (!('sendMessage' in bridge)) {
      throw new DomainError('EXEC_BACKEND_ERROR',
        `backend '${bridge.name}' does not support session messages`, 400);
    }
    await (bridge as { sendMessage(s: unknown, m: string): Promise<void> })
      .sendMessage(session, (req.body as { message: string }).message);
    return { ok: true };
  });

  // Surface the exec backend + verify allowlist so the UI can explain
  // what's available without leaking internals (credentials never leave
  // the server — only whether they're configured).
  app.get('/api/executions/config', async () => {
    // The default backend can change at runtime (Settings) — resolve the
    // bridge live, never report the boot-time one as current.
    const active = s.bridges.get(s.execConfig.backend) ?? s.bridge;
    return {
      backend: s.execConfig.backend,
      demo: active.isDemo,
      // Every configured backend — the UI can offer real routing choices.
      backends: [...s.bridges.values()].map(b => ({ name: b.name, demo: b.isDemo })),
      verifyCommands: s.execConfig?.verifyCommands ?? [],
      devinConfigured: Boolean(s.execConfig?.devinApiKey && s.execConfig?.devinOrgId),
      devinMaxAcu: s.execConfig?.devinMaxAcu ?? null,
    };
  });
}
