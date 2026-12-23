import fs from 'node:fs';
import path from 'node:path';
import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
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
import { registerSettingsRoutes } from './routes/settings.js';
import { repoRoot } from './config.js';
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
  /** Desktop experience: seed "My Workspace" on an empty database. */
  firstRun?: boolean;
  /** Where the built web UI lives (default <repo>/apps/web/dist). When it
   *  exists the API serves it — the desktop app needs ONE process, not two. */
  webDist?: string;
  /** Test hook for POST /api/shutdown — production closes the app + exits. */
  onShutdown?: () => void;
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

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof DomainError) {
      return reply.code(err.statusCode).send({
        error: err.message, code: err.code, details: err.details,
      });
    }
    const e = err as { statusCode?: number; message?: string };
    if (e.statusCode === 400) {
      return reply.code(400).send({ error: e.message ?? 'Bad request', code: 'BAD_REQUEST' });
    }
    console.error(`${req.method} ${req.url} failed:`, err);
    return reply.code(500).send({ error: 'Internal server error', code: 'INTERNAL' });
  });

  app.get('/api/health', async () => ({ ok: true, service: 'solo-hackathon-os' }));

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
  registerSettingsRoutes(app, services, { onShutdown: overrides.onShutdown });

  // Single-process desktop mode: the API also serves the built web UI.
  // API routes are registered first, so /api/* always wins; any other GET
  // falls through to index.html (SPA client-side routing).
  const webDist = overrides.webDist ?? path.join(repoRoot, 'apps', 'web', 'dist');
  const hasWeb = fs.existsSync(path.join(webDist, 'index.html'));
  if (hasWeb) {
    app.register(fastifyStatic, { root: webDist, index: ['index.html'] });
  }
  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) {
      return reply.code(404).send({ error: 'Not found', code: 'NOT_FOUND' });
    }
    if (hasWeb && (req.method === 'GET' || req.method === 'HEAD')) {
      return reply.sendFile('index.html');
    }
    return reply.code(404).send({
      error: 'The web UI has not been built yet — run `npm run build` once, or use `npm run dev:web` for development.',
      code: 'WEB_NOT_BUILT',
    });
  });

  app.addHook('onClose', async () => {
    // Stop run loops BEFORE closing the DB — a poll against a closed
    // database is noise, not a failure (a restarted instance re-attaches).
    services.runner.stop();
    services.appRunner.stopAll();
    db.close();
  });
  return app;
}
