import type { DatabaseSync } from 'node:sqlite';
import type { LlmConfig } from './config.js';
import { EventLog } from './domain/event-log.js';
import { AgentRegistry } from './domain/agents.js';
import { ProjectService } from './domain/projects.js';
import { TaskService } from './domain/tasks.js';
import { ArtifactManager } from './domain/artifacts.js';
import { ApprovalManager } from './domain/approvals.js';
import { EvidenceService } from './domain/evidence.js';
import { RunService } from './domain/runs.js';
import { WorkspaceManager } from './workspace/workspace.js';
import { AgentRunner } from './runtime/engine.js';
import { resolveProvider } from './runtime/providers/index.js';
import type { LLMProvider } from './runtime/providers/types.js';

export interface Services {
  db: DatabaseSync;
  events: EventLog;
  agents: AgentRegistry;
  projects: ProjectService;
  tasks: TaskService;
  artifacts: ArtifactManager;
  approvals: ApprovalManager;
  evidence: EvidenceService;
  workspace: WorkspaceManager;
  runs: RunService;
  provider: LLMProvider;
  runner: AgentRunner;
}

export function buildServices(db: DatabaseSync, dataDir: string, llm: LlmConfig, provider?: LLMProvider): Services {
  const events = new EventLog(db);
  const workspace = new WorkspaceManager(dataDir);
  const agents = new AgentRegistry(db, events);
  const projects = new ProjectService(db, events, workspace);
  const tasks = new TaskService(db, events, agents);
  const artifacts = new ArtifactManager(db, events, workspace);
  const approvals = new ApprovalManager(db, events);
  const evidence = new EvidenceService(db, events);
  const runs = new RunService(db, events, workspace);
  const resolvedProvider = provider ?? resolveProvider(llm);
  const runner = new AgentRunner(
    { agents, projects, tasks, artifacts, evidence, runs, workspace }, resolvedProvider,
  );

  // Cycle wiring: review→approval needs task writes; decide() drives tasks.
  tasks.approvals = approvals;
  artifacts.tasks = tasks;
  approvals.tasks = tasks;

  agents.seedIfEmpty();

  return { db, events, agents, projects, tasks, artifacts, approvals, evidence, workspace, runs, provider: resolvedProvider, runner };
}
