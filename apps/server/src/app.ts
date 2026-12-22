import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { openDatabase } from './db/database.js';
import { buildServices } from './services.js';
import { DomainError } from './domain/errors.js';
import { registerProjectRoutes } from './routes/projects.js';
import { registerTaskRoutes } from './routes/tasks.js';
import { registerAgentRoutes } from './routes/agents.js';
import { registerArtifactRoutes } from './routes/artifacts.js';
import { registerApprovalRoutes } from './routes/approvals.js';
import { registerEvidenceRoutes } from './routes/evidence.js';
import { registerExecutionRoutes } from './routes/executions.js';
import { registerWorkflowRoutes } from './routes/workflow.js';
import { registerProviderRoutes } from './routes/provider.js';
import { registerRunRoutes } from './routes/runs.js';
import { registerSkillRoutes } from './routes/skills.js';
import { registerConversationRoutes } from './routes/conversations.js';
import { registerTeamRoutes } from './routes/team.js';
import { registerUsageRoutes } from './routes/usage.js';
import { registerRepositoryRoutes } from './routes/repositories.js';
import type { ExecConfig, LlmConfig, SearchConfig } from './config.js';
import type { LLMProvider } from './runtime/providers/types.js';
import type { ExecutionBridge } from './runtime/exec/bridge.js';
import type { ResearchProvider } from './runtime/research.js';

export interface AppOverrides {
  exec?: ExecConfig;
  search?: SearchConfig;
  bridge?: ExecutionBridge;
  bridges?: Map<string, ExecutionBridge>;
  research?: ResearchProvider;
  skillsDir?: string;
}

export function buildApp(
  dataDir: string,
  llm: LlmConfig = { baseUrl: null, apiKey: null, model: null },
  provider?: LLMProvider,
  overrides: AppOverrides = {},
): FastifyInstance {
  const app = Fastify({ logger: false });
  const db = openDatabase(dataDir);
  const services = buildServices(db, dataDir, llm, provider, overrides);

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

  app.get('/api/health', async () => ({ ok: true, service: 'base-solutions' }));

  registerProjectRoutes(app, services);
  registerTaskRoutes(app, services);
  registerAgentRoutes(app, services);
  registerArtifactRoutes(app, services);
  registerApprovalRoutes(app, services);
  registerEvidenceRoutes(app, services);
  registerExecutionRoutes(app, services);
  registerWorkflowRoutes(app, services);
  registerProviderRoutes(app, services);
  registerRunRoutes(app, services);
  registerSkillRoutes(app, services);
  registerConversationRoutes(app, services);
  registerTeamRoutes(app, services);
  registerUsageRoutes(app, services);
  registerRepositoryRoutes(app, services);

  app.addHook('onClose', async () => {
    // Stop run loops BEFORE closing the DB — a poll against a closed
    // database is noise, not a failure (a restarted instance re-attaches).
    services.runner.stop();
    db.close();
  });
  return app;
}
