import type { DatabaseSync } from 'node:sqlite';
import { EventLog } from './domain/event-log.js';
import { AgentRegistry } from './domain/agents.js';
import { ProjectService } from './domain/projects.js';
import { TaskService } from './domain/tasks.js';
import { ArtifactManager } from './domain/artifacts.js';
import { ApprovalManager } from './domain/approvals.js';
import { WorkspaceManager } from './workspace/workspace.js';

export interface Services {
  db: DatabaseSync;
  events: EventLog;
  agents: AgentRegistry;
  projects: ProjectService;
  tasks: TaskService;
  artifacts: ArtifactManager;
  approvals: ApprovalManager;
  workspace: WorkspaceManager;
}

export function buildServices(db: DatabaseSync, dataDir: string): Services {
  const events = new EventLog(db);
  const workspace = new WorkspaceManager(dataDir);
  const agents = new AgentRegistry(db, events);
  const projects = new ProjectService(db, events, workspace);
  const tasks = new TaskService(db, events, agents);
  const artifacts = new ArtifactManager(db, events, workspace);
  const approvals = new ApprovalManager(db, events);

  // Cycle wiring: review→approval needs task writes; decide() drives tasks.
  tasks.approvals = approvals;
  artifacts.tasks = tasks;
  approvals.tasks = tasks;

  agents.seedIfEmpty();

  return { db, events, agents, projects, tasks, artifacts, approvals, workspace };
}
