import type { FastifyInstance } from 'fastify';
import type { Services } from '../services.js';

export function registerRuntimeRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/runtime/provider', async () => ({
    name: s.provider.name,
    demo: s.provider.isDemo,
    model: s.provider.model,
  }));

  app.post('/api/tasks/:id/run', async (req, reply) => {
    reply.code(202);
    return s.runner.runTask((req.params as { id: string }).id);
  });

  app.get('/api/tasks/:id/runs', async req =>
    s.runs.listForTask((req.params as { id: string }).id));

  app.get('/api/projects/:id/runs', async req =>
    s.runs.listForProject((req.params as { id: string }).id));

  app.get('/api/runs/:id', async req => {
    const id = (req.params as { id: string }).id;
    const run = s.runs.get(id);
    const trace = s.runs.readTrace(id);
    return { ...run, trace: trace ? JSON.parse(trace) : null };
  });
}
