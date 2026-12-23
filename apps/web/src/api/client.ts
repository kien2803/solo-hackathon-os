import type {
  Project, AgentTask, Agent, Artifact, ActivityEvent,
  ApprovalRequest, WorkspaceFile, TaskStatus, AgentRun, ProviderInfo, ProviderCheckResult, TraceStep,
  EvidenceItem, EvidenceKind, EvidenceStatus, ExecutionSession,
  Conversation, ConversationMessage, TeamMessage, AgentHandoff,
  UsageRecord, BudgetPolicy, ProjectAppStatus, SkillAssignment,
} from '@shos/shared';

export class ApiError extends Error {
  constructor(public code: string, message: string, public status: number, public details?: unknown) {
    super(message);
  }
}

async function req<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(data.code ?? 'ERROR', data.error ?? `HTTP ${res.status}`, res.status, data.details);
  }
  return data as T;
}

const get = <T>(url: string) => req<T>('GET', url);
const post = <T>(url: string, body?: unknown) => req<T>('POST', url, body);
const patch = <T>(url: string, body: unknown) => req<T>('PATCH', url, body);
const put = <T>(url: string, body: unknown) => req<T>('PUT', url, body);

export const api = {
  // service
  health: () => get<{ ok: boolean; service: string }>('/api/health'),

  // projects
  listProjects: () => get<Project[]>('/api/projects'),
  getProject: (id: string) => get<Project>(`/api/projects/${id}`),
  createProject: (input: { name: string; description?: string; goal?: string }) =>
    post<Project>('/api/projects', input),
  updateProject: (id: string, changes: Partial<Pick<Project, 'name' | 'description' | 'goal' | 'status' | 'execBackend' | 'appUrl'>>) =>
    patch<Project>(`/api/projects/${id}`, changes),
  projectApp: (id: string) => get<ProjectAppStatus>(`/api/projects/${id}/app`),
  startProjectApp: (id: string) => post<ProjectAppStatus>(`/api/projects/${id}/app/start`),
  stopProjectApp: (id: string) => post<ProjectAppStatus>(`/api/projects/${id}/app/stop`),

  // tasks
  listTasks: (projectId: string) => get<AgentTask[]>(`/api/projects/${projectId}/tasks`),
  createTask: (projectId: string, input: Partial<AgentTask> & { title: string }) =>
    post<AgentTask>(`/api/projects/${projectId}/tasks`, input),
  updateTask: (id: string, changes: Partial<AgentTask>) => patch<AgentTask>(`/api/tasks/${id}`, changes),
  transitionTask: (id: string, to: TaskStatus, note?: string) =>
    post<AgentTask>(`/api/tasks/${id}/status`, { to, note }),
  taskEvents: (id: string) => get<ActivityEvent[]>(`/api/tasks/${id}/events`),

  // agents
  listAgents: () => get<Agent[]>('/api/agents'),
  updateAgent: (id: string, changes: { status?: Agent['status']; model?: string | null }) =>
    patch<Agent>(`/api/agents/${id}`, changes),

  // artifacts
  listArtifacts: (projectId: string) => get<Artifact[]>(`/api/projects/${projectId}/artifacts`),
  getArtifact: (id: string) => get<Artifact & { content: string }>(`/api/artifacts/${id}`),
  artifactVersions: (id: string) =>
    get<{ version: number; note: string; createdBy: string; createdAt: string }[]>(
      `/api/artifacts/${id}/versions`),
  createArtifact: (projectId: string, input: { path: string; name?: string; content?: string; sourceTaskId?: string }) =>
    post<Artifact>(`/api/projects/${projectId}/artifacts`, input),
  saveArtifactContent: (id: string, content: string, note?: string) =>
    put<Artifact>(`/api/artifacts/${id}/content`, { content, note }),

  // workspace
  listFiles: (projectId: string) => get<WorkspaceFile[]>(`/api/projects/${projectId}/files`),
  readFile: (projectId: string, path: string) =>
    get<{ path: string; content: string }>(`/api/projects/${projectId}/file?path=${encodeURIComponent(path)}`),

  // events + approvals
  listEvents: (projectId: string) => get<ActivityEvent[]>(`/api/projects/${projectId}/events`),
  listApprovals: (projectId: string, status?: string) =>
    get<ApprovalRequest[]>(`/api/projects/${projectId}/approvals${status ? `?status=${status}` : ''}`),
  decideApproval: (id: string, decision: 'approved' | 'rejected' | 'changes_requested', resolution?: string) =>
    post<ApprovalRequest>(`/api/approvals/${id}/decide`, { decision, resolution }),

  // agent runtime (M2)
  providerInfo: () => get<ProviderInfo>('/api/runtime/provider'),
  testProvider: () => post<ProviderCheckResult>('/api/runtime/provider/check'),
  // Devin-agent-runtime: `engine` selects the run engine — 'llm' is the
  // in-process reasoning loop; a backend name ('devin') drives a real
  // external session and still needs `confirmed` for real backends.
  runTask: (id: string, opts?: { engine?: string; confirmed?: boolean; repoId?: string }) =>
    post<AgentRun>(`/api/tasks/${id}/run`, opts ?? {}),
  taskRuns: (id: string) => get<AgentRun[]>(`/api/tasks/${id}/runs`),
  projectRuns: (projectId: string) => get<AgentRun[]>(`/api/projects/${projectId}/runs`),
  getRun: (id: string) => get<AgentRun & { trace: { steps: TraceStep[] } | null }>(`/api/runs/${id}`),
  escalateRun: (id: string) => post<AgentTask>(`/api/runs/${id}/escalate`),
  evaluateTask: (id: string) => post<AgentTask>(`/api/tasks/${id}/evaluate`),
  // R2: synchronous Evaluator quality verdict over the task's real
  // artifacts — advisory, recorded as unverified evidence.
  qualityReview: (id: string) =>
    post<{ task: AgentTask; verdict: import('@shos/shared').QualityVerdict }>(
      `/api/tasks/${id}/quality-review`),
  scaffoldPipeline: (projectId: string, goal?: string) =>
    post<AgentTask[]>(`/api/projects/${projectId}/scaffold`, goal ? { goal } : {}),
  dreamerKickoff: (projectId: string, goal?: string) =>
    post<{ created: boolean; tasks: AgentTask[] }>(
      `/api/projects/${projectId}/dreamer-kickoff`, goal ? { goal } : {},
    ),
  runNextTask: (projectId: string, opts?: { engine?: string; confirmed?: boolean; repoId?: string }) =>
    post<AgentRun>(`/api/projects/${projectId}/run-next`, opts ?? {}),
  // R4: advisories — deterministic anomaly scan + board broadcast.
  advisories: (projectId: string) =>
    get<{ advisories: import('@shos/shared').Advisory[] }>(`/api/projects/${projectId}/advisories`),
  broadcastAdvisories: (projectId: string) =>
    post<{ advisories: import('@shos/shared').Advisory[]; posted: boolean }>(
      `/api/projects/${projectId}/advisories/broadcast`),
  decomposeGoal: (projectId: string, goal?: string) =>
    post<{ approval: ApprovalRequest; plan: { goal: string; tasks: unknown[] } }>(
      `/api/projects/${projectId}/decompose`, goal ? { goal } : {},
    ),
  generateProgressReport: (projectId: string) =>
    post<{ artifact: Artifact; report: string }>(`/api/projects/${projectId}/progress-report`),
  generateReadinessReport: (projectId: string) =>
    post<{
      verdict: 'ready' | 'needs_work' | 'not_ready';
      checks: { id: string; label: string; status: string; detail: string }[];
      report: Artifact; checklist: Artifact;
    }>(`/api/projects/${projectId}/readiness-report`),

  // evidence register (M7)
  listEvidence: (projectId: string, filter?: { kind?: EvidenceKind; status?: EvidenceStatus }) => {
    const q = new URLSearchParams();
    if (filter?.kind) q.set('kind', filter.kind);
    if (filter?.status) q.set('status', filter.status);
    const qs = q.toString();
    return get<EvidenceItem[]>(`/api/projects/${projectId}/evidence${qs ? `?${qs}` : ''}`);
  },
  createEvidence: (projectId: string, input: {
    kind: EvidenceKind; statement: string; source?: string; status?: EvidenceStatus; notes?: string;
  }) => post<EvidenceItem>(`/api/projects/${projectId}/evidence`, input),
  updateEvidence: (id: string, changes: {
    kind?: EvidenceKind; statement?: string; source?: string; status?: EvidenceStatus; notes?: string;
  }) => patch<EvidenceItem>(`/api/evidence/${id}`, changes),

  // execution sessions (M10/M12)
  delegateTask: (id: string, instructions?: string, confirmed?: boolean,
    repoId?: string, backend?: string) =>
    post<ExecutionSession>(`/api/tasks/${id}/delegate`, {
      ...(instructions ? { instructions } : {}),
      ...(confirmed ? { confirmed: true } : {}),
      ...(repoId ? { repoId } : {}),
      ...(backend ? { backend } : {}),
    }),
  listExecutions: (projectId: string) => get<ExecutionSession[]>(`/api/projects/${projectId}/executions`),
  getExecution: (id: string) => get<ExecutionSession>(`/api/executions/${id}`),
  collectExecution: (id: string) => post<ExecutionSession>(`/api/executions/${id}/collect`),
  cancelExecution: (id: string) => post<ExecutionSession>(`/api/executions/${id}/cancel`),
  verifyExecution: (id: string, command?: string) =>
    post<ExecutionSession>(`/api/executions/${id}/verify`, command ? { command } : {}),
  // R3: real unified diff collected for the session — 404 until one exists.
  getExecutionDiff: (id: string) => get<{ path: string; content: string }>(`/api/executions/${id}/diff`),
  sendExecutionMessage: (id: string, message: string) =>
    post<{ ok: boolean }>(`/api/executions/${id}/message`, { message }),
  execConfig: () => get<{
    backend: string; demo: boolean; verifyCommands: string[];
    backends?: { name: string; demo: boolean }[];
    devinConfigured?: boolean; devinMaxAcu?: number | null;
  }>('/api/executions/config'),

  // repository registry (Phase 7) — sessions may only target these repos
  listRepositories: (projectId: string) =>
    get<import('@shos/shared').ProjectRepository[]>(`/api/projects/${projectId}/repositories`),
  registerRepository: (projectId: string, input: {
    name: string; kind: 'local_path' | 'git_remote'; locator: string; isDefault?: boolean;
  }) => post<import('@shos/shared').ProjectRepository>(`/api/projects/${projectId}/repositories`, input),

  // agent chat (Phase 2)
  listConversations: (projectId: string) => get<Conversation[]>(`/api/projects/${projectId}/conversations`),
  createConversation: (projectId: string, agentId: string, title?: string) =>
    post<Conversation>(`/api/projects/${projectId}/conversations`, { agentId, title }),
  getConversation: (id: string) =>
    get<{ conversation: Conversation; messages: ConversationMessage[] }>(`/api/conversations/${id}`),
  sayToConversation: (id: string, content: string) =>
    post<ConversationMessage>(`/api/conversations/${id}/messages`, { content }),
  convertConversation: (id: string, title?: string) =>
    post<AgentTask>(`/api/conversations/${id}/convert-to-task`, title ? { title } : {}),
  archiveConversation: (id: string) => post<Conversation>(`/api/conversations/${id}/archive`),

  // team collaboration (Phase 3)
  listTeamMessages: (projectId: string) => get<TeamMessage[]>(`/api/projects/${projectId}/team`),
  postTeamMessage: (projectId: string, content: string, language?: string) =>
    post<TeamMessage>(`/api/projects/${projectId}/team/messages`, { content, language }),
  teamReport: (projectId: string, language?: string) =>
    post<TeamMessage>(`/api/projects/${projectId}/team/report`, { language }),
  teamDiscussStatus: (projectId: string) =>
    get<import('@shos/shared').TeamDiscussStatus>(`/api/projects/${projectId}/team/discuss`),
  startTeamDiscuss: (projectId: string, input: { topic?: string; rounds?: number; language?: string }) =>
    post<import('@shos/shared').TeamDiscussStatus>(`/api/projects/${projectId}/team/discuss`, input),
  listHandoffs: (projectId: string) => get<AgentHandoff[]>(`/api/projects/${projectId}/handoffs`),
  decideHandoff: (id: string, decision: 'accepted' | 'rejected', createTask?: boolean) =>
    post<AgentHandoff>(`/api/handoffs/${id}/decide`, { decision, createTask }),

  // skills (Phase 1) — assignments + resolved tools for the agent inspector
  agentSkills: (id: string) => get<{
    agent: string;
    assignments: SkillAssignment[];
    resolved: { skillIds: string[]; instructions: string; toolNames: string[]; warnings: string[] };
  }>(`/api/agents/${id}/skills`),

  // usage & budget (Phase 4)
  projectUsage: (projectId: string) => get<{
    records: UsageRecord[];
    policies: BudgetPolicy[];
    summary: {
      llmTokens: { tokens: number; units: number; cost: number; count: number };
      devinAcus: { tokens: number; units: number; cost: number; count: number };
      sessions: { tokens: number; units: number; cost: number; count: number };
      estimated: { tokens: number; units: number; cost: number; count: number };
      unavailable: { tokens: number; units: number; cost: number; count: number };
    };
  }>(`/api/projects/${projectId}/usage`),
  setBudgetPolicy: (input: {
    scope: BudgetPolicy['scope']; scopeId?: string;
    metric: BudgetPolicy['metric']; maxValue: number;
  }) => post<BudgetPolicy>('/api/usage/policies', input),
  deleteBudgetPolicy: (id: string) => req<void>('DELETE', `/api/usage/policies/${id}`),

  // Devin-agent-runtime — per-agent ACU allocation (internal budgets on
  // the shared Devin account) and the account-vs-internal quota view.
  agentUsage: (projectId?: string) =>
    get<import('@shos/shared').AgentUsageSummary[]>(
      `/api/usage/agents${projectId ? `?project=${projectId}` : ''}`),
  devinUsage: () => get<{
    configured: boolean;
    account: { source: 'unavailable' | 'actual'; note: string; consumedUnits: number; heldUnits: number };
    internal: {
      globalBudget: number | null; sessionCap: number | null; concurrencyLimit: number | null;
    };
  }>('/api/usage/devin'),

  // Settings screen — masked config views only; secrets never come back.
  getSettings: () => get<import('@shos/shared').SettingsView>('/api/settings'),
  saveLlmSettings: (input: { baseUrl: string; model: string; apiKey?: string }) =>
    put<import('@shos/shared').SettingsView>('/api/settings/llm', input),
  clearLlmSettings: () => req<import('@shos/shared').SettingsView>('DELETE', '/api/settings/llm'),
  saveDevinSettings: (input: {
    apiKey?: string; orgId?: string; baseUrl?: string; maxAcu?: number | null;
  }) => put<import('@shos/shared').SettingsView>('/api/settings/devin', input),
  clearDevinSettings: () => req<import('@shos/shared').SettingsView>('DELETE', '/api/settings/devin'),
  setExecBackend: (backend: string) =>
    put<import('@shos/shared').SettingsView>('/api/settings/exec-backend', { backend }),
  testLlmSettings: (input?: { baseUrl?: string; model?: string; apiKey?: string }) =>
    post<import('@shos/shared').SettingsTestResult>('/api/settings/llm/test', input ?? {}),
  testDevinSettings: (input?: { apiKey?: string; orgId?: string; baseUrl?: string }) =>
    post<import('@shos/shared').SettingsTestResult>('/api/settings/devin/test', input ?? {}),
  openDataDir: () => post<{ ok: boolean; dir: string }>('/api/settings/open-data-dir'),
};

/** Poll a run until it leaves 'running'. Runs are async since M9.1 —
 *  POST /run returns 202 immediately and the loop finishes in the
 *  background. */
export async function pollRun(
  runId: string,
  opts: { intervalMs?: number; timeoutMs?: number } = {},
): Promise<AgentRun> {
  const interval = opts.intervalMs ?? 1000;
  const deadline = Date.now() + (opts.timeoutMs ?? 5 * 60_000);
  for (;;) {
    const run = await api.getRun(runId);
    if (run.status !== 'running') return run;
    if (Date.now() > deadline) {
      throw new ApiError('POLL_TIMEOUT', 'The run is still going — check back shortly.', 408);
    }
    await new Promise(r => setTimeout(r, interval));
  }
}

/** Same idea for execution sessions: poll until the worker reports a
 *  terminal-or-awaiting state. */
export async function pollExecution(
  id: string,
  opts: { intervalMs?: number; timeoutMs?: number } = {},
): Promise<ExecutionSession> {
  const interval = opts.intervalMs ?? 1500;
  const deadline = Date.now() + (opts.timeoutMs ?? 30 * 60_000);
  for (;;) {
    const s = await api.getExecution(id);
    if (s.status !== 'dispatched' && s.status !== 'running') return s;
    if (Date.now() > deadline) {
      throw new ApiError('POLL_TIMEOUT', 'The execution session is still running — check back shortly.', 408);
    }
    await new Promise(r => setTimeout(r, interval));
  }
}
