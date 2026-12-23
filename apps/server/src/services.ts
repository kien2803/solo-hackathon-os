import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { ExecConfig, LlmConfig, SearchConfig } from './config.js';
import { repoRoot } from './config.js';
import { SkillRegistry } from './skills/registry.js';
import { SkillResolver } from './skills/resolver.js';
import { ConversationService } from './conversations/service.js';
import { TeamBoard } from './team/board.js';
import { HandoffService } from './team/handoffs.js';
import { TeamReporter } from './team/reporter.js';
import { TeamDiscussion } from './team/discussion.js';
import { EventLog } from './domain/event-log.js';
import { reconcileOnBoot } from './domain/recovery.js';
import { AgentRegistry } from './domain/agents.js';
import { ProjectService } from './domain/projects.js';
import { TaskService } from './domain/tasks.js';
import { ArtifactManager } from './domain/artifacts.js';
import { ApprovalManager } from './domain/approvals.js';
import { EvidenceService } from './domain/evidence.js';
import { ExecutionService } from './domain/executions.js';
import { RepositoryRegistry } from './domain/repositories.js';
import { RunService } from './domain/runs.js';
import { AppRunner } from './domain/app-runner.js';
import { WorkspaceManager } from './workspace/workspace.js';
import { AgentRunner } from './runtime/engine.js';
import { resolveProvider } from './runtime/providers/index.js';
import type { LLMProvider } from './runtime/providers/types.js';
import type { ExecutionBridge } from './runtime/exec/bridge.js';
import { resolveExecutionBridge } from './runtime/exec/bridge.js';
import type { ResearchProvider } from './runtime/research.js';
import { resolveResearchProvider } from './runtime/research.js';
import { UsageLedger } from './usage/ledger.js';
import { BudgetGuard } from './usage/budget-guard.js';
import { MutableProvider } from './runtime/providers/mutable.js';
import { QueuedProvider } from './runtime/providers/queued.js';
import { SettingsService } from './settings/settings.js';
import { AdvisorService } from './domain/advisor.js';

export interface Services {
  db: DatabaseSync;
  events: EventLog;
  agents: AgentRegistry;
  projects: ProjectService;
  tasks: TaskService;
  artifacts: ArtifactManager;
  approvals: ApprovalManager;
  evidence: EvidenceService;
  executions: ExecutionService;
  workspace: WorkspaceManager;
  runs: RunService;
  appRunner: AppRunner;
  provider: LLMProvider;
  /** The configured default backend's bridge — sessions may run on any
   *  configured bridge; per-session routing goes through executions. */
  bridge: ExecutionBridge;
  bridges: Map<string, ExecutionBridge>;
  repositories: RepositoryRegistry;
  research: ResearchProvider;
  execConfig: ExecConfig;
  skills: SkillRegistry;
  skillResolver: SkillResolver;
  conversations: ConversationService;
  board: TeamBoard;
  handoffs: HandoffService;
  reporter: TeamReporter;
  discussion: TeamDiscussion;
  runner: AgentRunner;
  usage: UsageLedger;
  budget: BudgetGuard;
  settings: SettingsService;
  /** R4: deterministic anomaly detection + advisory broadcast. */
  advisor: AdvisorService;
}

const DEFAULT_EXEC: ExecConfig = {
  backend: 'demo', // tests/dev default to the honest simulator; prod sets SHOS_EXEC_BACKEND
  orcaBin: 'orca', orcaAgent: 'codex', orcaRepo: repoRoot,
  dispatchTimeoutMs: 120_000, pollTimeoutMs: 15_000, runTimeoutMs: 30 * 60_000,
  verifyCommands: ['npm test', 'npm run typecheck', 'npm run build',
    'git status --porcelain', 'git diff --stat'],
  verifyTimeoutMs: 300_000,
  devinApiKey: null, devinOrgId: null,
  devinBaseUrl: 'https://api.devin.ai', devinMaxAcu: null,
};

const DEFAULT_SEARCH: SearchConfig = {
  provider: null, apiKey: null, fetchTimeoutMs: 10_000, fetchMaxChars: 40_000,
  allowPrivate: false,
};

export function buildServices(
  db: DatabaseSync,
  dataDir: string,
  llm: LlmConfig,
  provider?: LLMProvider,
  opts: {
    exec?: ExecConfig; search?: SearchConfig;
    bridge?: ExecutionBridge; bridges?: Map<string, ExecutionBridge>;
    research?: ResearchProvider;
    skillsDir?: string;
    /** Desktop experience: seed "My Workspace" on a truly empty database
     *  (first launch). Off by default — tests opt in explicitly. */
    firstRun?: boolean;
  } = {},
): Services {
  const events = new EventLog(db);
  // Phase 9: reconcile state that can't survive a restart BEFORE any
  // service is used — stale 'running' runs, 'working' agents, expired
  // budget reservations. Execution sessions are left for refresh().
  const boot = reconcileOnBoot(db, events);
  if (boot.runsFailed || boot.sessionsPending) {
    console.log(`[recovery] restart reconciliation: ${boot.runsFailed} stale run(s) failed, ` +
      `${boot.sessionsPending} execution session(s) pending refresh`);
  }
  const workspace = new WorkspaceManager(dataDir);
  const agents = new AgentRegistry(db, events);
  const projects = new ProjectService(db, events, workspace);
  const tasks = new TaskService(db, events, agents);
  const artifacts = new ArtifactManager(db, events, workspace);
  const approvals = new ApprovalManager(db, events);
  const evidence = new EvidenceService(db, events);
  const runs = new RunService(db, events, workspace);
  // App preview: spawns the project's own dev server
  // (workspaces/<id>/app, `npm run dev`) so the Dashboard can iframe it.
  const appRunner = new AppRunner(projects, workspace, events, path.join(dataDir, 'logs'));
  const execCfg = opts.exec ?? DEFAULT_EXEC;
  const searchCfg = opts.search ?? DEFAULT_SEARCH;
  // Phase 7: every configured backend gets a bridge — sessions dispatch,
  // poll, collect and stop on the backend stamped on the session row.
  const bridges = opts.bridges ?? new Map<string, ExecutionBridge>(
    (['demo', 'orca', 'devin', 'disabled'] as const)
      // Every real bridge holds THE SAME execCfg — a spread copy would
      // freeze boot-time credentials and silently break Settings live-apply.
      .map(b => [b, resolveExecutionBridge(execCfg, b)]));
  if (opts.bridge) {
    // Injected (test) bridge: reachable under its own name AND the
    // configured default, so delegate() routes to it either way.
    bridges.set(opts.bridge.name, opts.bridge);
    bridges.set(execCfg.backend, opts.bridge);
  }
  const bridge = opts.bridge ?? bridges.get(execCfg.backend)!;
  const repositories = new RepositoryRegistry(db, events);
  const research = opts.research ?? resolveResearchProvider(searchCfg);
  // Phase 4: append-only usage ledger + budget guard, constructed before
  // the services that consume them.
  const usage = new UsageLedger(db);
  const budget = new BudgetGuard(usage, db);
  const executions = new ExecutionService(
    db, events, artifacts, evidence, bridges, execCfg.backend, execCfg, usage, budget);
  // MutableProvider keeps one stable reference for every consumer so
  // Settings can connect a real provider at runtime without a restart.
  // QueuedProvider sits in front of it: local models serialize inference
  // anyway, so the queue orders WHO waits — founder-facing calls preempt
  // queued background work (discussion rounds).
  const mutableProvider = new MutableProvider(provider ?? resolveProvider(llm));
  const resolvedProvider = new QueuedProvider(mutableProvider);

  // Phase 1: load versioned skill packs, record them, seed default
  // assignments (agent pack + all shared packs). Skills may suggest tools;
  // the resolver intersects with agent.capabilities — never grants.
  const skills = new SkillRegistry(db, opts.skillsDir ?? path.join(repoRoot, 'skills'));
  skills.load();
  const skillResolver = new SkillResolver(skills);
  // Phase 3: team room + handoffs + read-only Team Reporter.
  const board = new TeamBoard(db);
  const handoffs = new HandoffService(db, events, agents, tasks, board);
  const reporter = new TeamReporter(board,
    { events, agents, tasks, artifacts, approvals, executions, handoffs, usage, budget },
    resolvedProvider);
  // Group-messenger behavior of the room: agents discuss a topic with
  // each other in plain language, on demand and metered per message.
  const discussion = new TeamDiscussion(board,
    { agents, projects, usage, budget }, resolvedProvider);
  const runner = new AgentRunner(
    { agents, projects, tasks, artifacts, evidence, executions, runs, workspace, research, skills: skillResolver, handoffs, board, usage, budget,
      exec: { backend: execCfg.backend, pollTimeoutMs: execCfg.pollTimeoutMs, runTimeoutMs: execCfg.runTimeoutMs } },
    resolvedProvider,
  );
  // Devin-agent-runtime: runs linked to sessions that outlived a restart
  // re-attach here — the worker lives externally, the driver just resumes
  // polling/collecting on its own session.
  runner.resumeDetached();
  const conversations = new ConversationService(
    db, events, agents, projects, tasks, artifacts, skillResolver, resolvedProvider,
    usage, budget,
  );

  // Cycle wiring: review→approval needs task writes; decide() drives tasks;
  // collected executions link back to their task.
  tasks.approvals = approvals;
  artifacts.tasks = tasks;
  approvals.tasks = tasks;
  executions.tasks = tasks;
  executions.projects = projects;
  executions.repositories = repositories;

  agents.seedIfEmpty();
  skills.seedAssignments(agents.list().map(a => a.id));

  // Desktop first-run: a brand-new install gets a usable workspace
  // immediately — empty project, no fabricated progress.
  if (opts.firstRun && projects.list().length === 0) {
    projects.create({
      name: 'My Workspace',
      description: 'Your default workspace — rename it or create a new project anytime.',
    });
  }

  const settings = new SettingsService(
    dataDir,
    { provider: mutableProvider, execConfig: execCfg, bridges, executions, events },
  );

  // R4: the advisor reads live state and reports anomalies to the board —
  // it proposes, the Founder disposes. No advisory ever self-executes.
  const advisor = new AdvisorService(
    { tasks, runs, executions, approvals, agents }, board, events);

  return {
    db, events, agents, projects, tasks, artifacts, approvals, evidence,
    executions, workspace, runs, appRunner, provider: resolvedProvider, bridge, bridges,
    repositories, research,
    execConfig: execCfg, skills, skillResolver, conversations,
    board, handoffs, reporter, discussion, runner, usage, budget, settings, advisor,
  };
}
