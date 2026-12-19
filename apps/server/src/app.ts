import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { openDatabase } from './db/database.js';
import { buildServices } from './services.js';
import { DomainError } from './domain/errors.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerTaskRoutes } from './routes/tasks.js';
import { registerAgentRoutes } from './routes/agents.js';
import { registerArtifactRoutes } from './routes/artifacts.js';
import { registerMiscRoutes } from './routes/misc.js';

export function buildApp(dataDir: string): FastifyInstance {
  const app = Fastify({ logger: false });
  const db = openDatabase(dataDir);
  const services = buildServices(db, dataDir);

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof DomainError) {
      return reply.code(err.statusCode).send({
        error: err.message, code: err.code, details: err.details,
      });
    }
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode === 400) {
      return reply.code(400).send({ error: e.message ?? 'Bad request', code: 'BAD_REQUEST' });
    }
    app.log.error(err);
    return reply.code(500).send({ error: 'Internal server error', code: 'INTERNAL' });
  });

  registerMiscRoutes(app, services);
  registerProjectRoutes(app, services);
  registerTaskRoutes(app, services);
  registerAgentRoutes(app, services);
  registerArtifactRoutes(app, services);

  app.addHook('onClose', async () => { db.close(); });
  return app;
}
