// Domain model for Solo Hackathon OS — shared between server and web.
// Keep in sync with docs/architecture.md §3.

export type TaskStatus =
  | 'pending'
  | 'in_progress'
  | 'review'
  | 'completed'
  | 'blocked'
  | 'failed'
  | 'needs_approval'
  | 'cancelled';

export type TaskPriority = 'low' | 'medium' | 'high' | 'critical';

export const TASK_STATUSES: readonly TaskStatus[] = [
  'pending', 'in_progress', 'review', 'completed',
  'blocked', 'failed', 'needs_approval', 'cancelled',
] as const;

export const TASK_PRIORITIES: readonly TaskPriority[] = [
  'low', 'medium', 'high', 'critical',
] as const;

export interface Project {
  id: string;
  name: string;
  description: string;
  goal: string;
  status: 'active' | 'paused' | 'archived';
  /** Per-project execution routing override; '' = use the global backend. */
  execBackend: string;
  /** URL the Dashboard previews when the founder presses "Run app".
   *  '' = unset — the AppRunner fills it when it spawns a dev server
   *  from workspaces/<id>/app, or the founder sets it by hand. */
  appUrl: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectAppStatus {
  /** A runnable app exists — app/package.json in the project workspace
   *  or a configured appUrl. */
  hasApp: boolean;
  /** Effective preview URL; '' when nothing is configured or spawned yet. */
  url: string;
  /** Something answers at url right now (managed or external). */
  running: boolean;
  /** The API spawned the dev server (stoppable via /app/stop). */
  managed: boolean;
  /** A start() call is in flight for this project. */
  busy: boolean;
}

export interface AgentTask {
  id: string;
  projectId: string;
  title: string;
  description: string;
  assignedAgent: string;
  status: TaskStatus;
  priority: TaskPriority;
  dependencies: string[];
  acceptanceCriteria: string[];
  artifacts: string[];
  createdAt: string;
  updatedAt: string;
}

export type AgentStatus = 'idle' | 'working' | 'paused' | 'error';

export interface Agent {
  id: string;
  name: string;
  role: string;
  description: string;
  capabilities: string[];
  model: string | null;
  status: AgentStatus;
  currentTaskId: string | null;
  createdAt: string;
}

export type ArtifactStatus = 'draft' | 'review' | 'approved' | 'archived';
export type ArtifactType = 'markdown' | 'code' | 'json' | 'diagram' | 'report' | 'other';

export interface Artifact {
  id: string;
  projectId: string;
  name: string;
  type: ArtifactType;
  path: string;
  ownerAgent: string;
  version: number;
  status: ArtifactStatus;
  sourceTaskId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ActivityEvent {
  id: string;
  projectId: string;
  taskId: string | null;
  type: string;
  actor: string;
  message: string;
  data: string;
  createdAt: string;
}

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'changes_requested';

export interface ApprovalRequest {
  id: string;
  projectId: string;
  taskId: string | null;
  type: string;
  title: string;
  description: string;
  risk: string;
  payload: string;
  status: ApprovalStatus;
  requestedBy: string;
  resolvedBy: string | null;
  resolution: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface WorkspaceFile {
  path: string;
  kind: 'file' | 'dir';
  size: number;
  updatedAt: string;
}

// ── Agent runs (M2) ────────────────────────────────────────────────────────

export type RunStatus = 'running' | 'completed' | 'failed' | 'timeout';

/** Evaluator's scored verdict over a task's real artifacts — the
 *  synchronous quality-review path (advisory; recorded as unverified
 *  evidence, never an auto-decision). */
export interface QualityVerdict {
  score: number; // 1–5
  criteria: { criterion: string; verdict: 'met' | 'partial' | 'unmet'; note: string }[];
  weaknesses: string[];
  recommendation: 'approve' | 'request_changes' | 'escalate';
  summary: string;
}

export interface AgentRun {
  id: string;
  projectId: string;
  taskId: string;
  agentId: string;
  provider: string;
  demo: boolean;
  /** Which engine drove this run — 'llm' (in-process reasoning loop) or
   *  an execution backend name ('devin', 'demo', 'orca'). */
  engine: string;
  /** The execution session this run drives, when engine is a backend. */
  executionSessionId: string | null;
  status: RunStatus;
  iterations: number;
  artifactsWritten: number;
  summary: string;
  error: string;
  tracePath: string | null;
  startedAt: string;
  finishedAt: string | null;
}

export interface TraceStep {
  at: string;
  kind: 'llm_call' | 'llm_response' | 'tool_call' | 'tool_result' | 'final' | 'error';
  detail: Record<string, unknown>;
}

export interface ProviderInfo {
  name: string;
  demo: boolean;
  model: string | null;
}

export interface ProviderCheckResult {
  ok: boolean;
  /** True when the check was skipped because no real LLM is configured. */
  demo: boolean;
  provider: string;
  model: string | null;
  latencyMs: number | null;
  message: string;
}

// ── Settings screen (desktop experience) ────────────────────────────────────
// Masked, non-secret view of app-managed configuration — API keys and org
// ids NEVER appear here. `source` tells the UI which fields env vars own.
export interface SettingsView {
  llm: {
    configured: boolean;
    source: 'env' | 'app' | null;
    baseUrl: string | null;
    model: string | null;
    apiKeySet: boolean;
  };
  devin: {
    configured: boolean;
    source: 'env' | 'app' | null;
    /** Masked (abc•••xyz) — never the raw id. */
    orgIdMasked: string | null;
    baseUrl: string;
    maxAcu: number | null;
    apiKeySet: boolean;
  };
  execBackend: {
    value: string;
    source: 'env' | 'app' | null;
  };
  dataDir: string;
}

export interface SettingsTestResult {
  ok: boolean;
  latencyMs?: number;
  message: string;
}

// ── Evidence register (M7) ─────────────────────────────────────────────────
// First-class records backing every claim the proposal makes. Agents record
// entries as `unverified`; only a human can mark `verified` (and only with a
// source). Wrong entries are `refuted`, never deleted — the register is an
// audit trail, not a scratchpad.

export type EvidenceKind = 'claim' | 'observation' | 'benchmark' | 'demo_assertion';
export type EvidenceStatus = 'unverified' | 'verified' | 'refuted' | 'unknown';

export const EVIDENCE_KINDS: readonly EvidenceKind[] = [
  'claim', 'observation', 'benchmark', 'demo_assertion',
] as const;

export const EVIDENCE_STATUSES: readonly EvidenceStatus[] = [
  'unverified', 'verified', 'refuted', 'unknown',
] as const;

export interface EvidenceItem {
  id: string;
  projectId: string;
  kind: EvidenceKind;
  statement: string;
  source: string;
  status: EvidenceStatus;
  notes: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

// ── Execution sessions (M10) ──────────────────────────────────────────────
// A task handoff to an external coding agent (Orca worker). The session is
// the durable record; results are imported as artifacts + unverified
// evidence — collection never completes the task, humans still decide.

export type ExecutionStatus =
  | 'dispatched'
  | 'running'
  | 'awaiting_collection'
  | 'completed'
  | 'failed'
  | 'cancelled';

export const EXECUTION_STATUSES: readonly ExecutionStatus[] = [
  'dispatched', 'running', 'awaiting_collection', 'completed', 'failed', 'cancelled',
] as const;

export interface ExecPullRequest {
  url: string;
  /** GitHub-verified state when checked ('OPEN' | 'MERGED' | 'CLOSED'). */
  state?: string;
  title?: string;
  additions?: number;
  deletions?: number;
  changedFiles?: number;
  /** CI rollup from `gh pr view --json statusCheckRollup`:
   *  'SUCCESS' | 'FAILURE' | 'PENDING' | '' (no checks configured). */
  checkStatus?: string;
}

export interface ExecutionSession {
  id: string;
  projectId: string;
  taskId: string | null;
  agentId: string;
  /** Which backend produced this — 'orca' | 'demo' | future adapters. */
  backend: string;
  status: ExecutionStatus;
  instructions: string;
  worktree: string | null;
  dispatchId: string | null;
  /** Backend run/namespace id — Orca Run id, Devin run id, etc. */
  runId: string | null;
  /** Backend worktree selector (`repoId::path` for Orca) for cleanup. */
  worktreeId: string | null;
  /** Registered repository this session targeted (project_repositories). */
  repoId: string | null;
  resultSummary: string;
  diffSummary: string;
  /** Pull requests the remote session produced (Devin `pull_requests`,
   *  enriched with GitHub state when the server can verify them). */
  pullRequests: ExecPullRequest[];
  /** Last remote status_detail the backend reported (e.g.
   *  'suspended:out_of_quota') — empty until the bridge probes one.
   *  This is why a session failed when it fails remotely. */
  remoteStatusDetail: string;
  verifyCommand: string;
  verifyStatus: '' | 'passed' | 'failed';
  verifyOutput: string;
  /** What cancel() actually proved: 'stopped' = backend confirmed the
   *  worker died; 'abandoned' = fenced only, remote may still be live. */
  stopOutcome: '' | 'stopped' | 'abandoned';
  /** True while a cancelled-but-unconfirmed session may still be running
   *  in the backend (and accruing spend) — refresh() keeps polling it
   *  until the backend reports a terminal state. */
  remotePending: boolean;
  createdAt: string;
  updatedAt: string;
}

// ── Agent skills (Blueprint V1 Phase 1) ─────────────────────────────────────
// Skill content lives in versioned repo files (skills/<kind>/<id>/); the DB
// tracks assignments, active versions and checksums. A skill may REQUIRE
// tools — it can never GRANT them. Effective tools = skills' suggested tools
// ∩ the agent's Founder-approved capabilities.

export interface SkillManifest {
  skillId: string;
  version: string;
  kind: 'agent' | 'shared';
  description: string;
  /** When this pack applies (e.g. "any run assigned to the agent"). */
  activation: string;
  requiredInputs: string[];
  workflow: string[];
  expectedOutputs: { path: string; description: string }[];
  /** Tool names the pack is designed around — granted only if the agent's
   *  capabilities already allow them. */
  suggestedTools: string[];
  /** Capabilities the pack needs to fully function; missing ones surface as
   *  resolver warnings — they are never auto-granted. */
  requiredCapabilities: string[];
  evaluation: { criteria: string[] };
}

export interface Skill {
  /** `${skillId}@${version}` — unique row id. */
  id: string;
  skillId: string;
  version: string;
  kind: 'agent' | 'shared';
  description: string;
  /** sha256 of manifest + instructions — detects file drift. */
  checksum: string;
  /** Repo-relative pack directory. */
  path: string;
  enabled: boolean;
  updatedAt: string;
}

export interface SkillAssignment {
  agentId: string;
  /** skills.id (`skillId@version`). */
  skillId: string;
  assignedBy: string;
  createdAt: string;
}

/** What the engine actually runs with for one agent. */
export interface ResolvedSkillSet {
  agentId: string;
  /** Assigned skill ids in `skillId@version` form (audit provenance). */
  skillIds: string[];
  /** Composed system prompt: shared packs + agent pack. */
  instructions: string;
  /** Effective tool names: suggestedTools ∩ agent capabilities. */
  toolNames: string[];
  /** Skill requirements the agent's capabilities don't cover — surfaced
   *  honestly, never silently granted. */
  warnings: string[];
}

// ── Agent chat (Blueprint V1 Phase 2) ───────────────────────────────────────
// Direct Founder↔agent conversations. Chat turns are reasoning-only — the
// typed tool path stays behind task runs; converting a conversation into a
// task is the bridge from talk to work.

export type ConversationStatus = 'active' | 'archived';
export type ConversationRole = 'founder' | 'agent' | 'system';

export interface Conversation {
  id: string;
  projectId: string;
  agentId: string;
  title: string;
  status: ConversationStatus;
  /** Task created from this conversation, when converted. */
  taskId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationMessage {
  id: string;
  conversationId: string;
  role: ConversationRole;
  content: string;
  /** Skill ids (`skillId@version`) active for this turn — audit provenance. */
  skills: string[];
  /** Provider usage when returned (null = provider didn't report / founder msg). */
  usage: { promptTokens: number; completionTokens: number; totalTokens: number } | null;
  /** Provider name for agent turns; null for founder/system. */
  provider: string | null;
  createdAt: string;
}

// ── Team collaboration (Blueprint V1 Phase 3) ───────────────────────────────
// Handoffs are auditable agent→agent work transfers; team_messages is the
// shared room fed by founder posts, handoff notices, notable events and
// Team Reporter summaries (read-only — the reporter never executes or
// modifies project files).

export type HandoffStatus = 'pending' | 'accepted' | 'rejected';

export interface AgentHandoff {
  id: string;
  projectId: string;
  fromAgent: string;
  toAgent: string;
  /** Origin task the handoff was created from (context). */
  taskId: string | null;
  /** Task spawned on accept+createTask — distinct from the origin task. */
  resultTaskId: string | null;
  objective: string;
  findings: string;
  artifacts: string[];        // artifact ids being handed over
  evidence: string[];         // evidence ids cited
  openQuestions: string;
  acceptanceCriteria: string;
  nextAction: string;
  status: HandoffStatus;
  createdAt: string;
  updatedAt: string;
}

export type TeamMessageKind = 'founder' | 'reporter' | 'handoff' | 'event' | 'agent';

export interface TeamDiscussStatus {
  /** A group discussion is generating messages right now. */
  running: boolean;
  topic: string;
}

// ── Advisories (R4 — autonomous operations) ─────────────────────────────────
// Deterministic anomaly detection over live project state. Advisories are
// computed, never executed — each names a suggested action, but only the
// Founder can take it (approval authority is unchanged).

export type AdvisorySeverity = 'critical' | 'warning' | 'info';

export type AdvisoryKind =
  | 'failed_task'          // task in 'failed' — retry or escalate
  | 'retry_exhausted'      // task failed ≥ retry cap — escalate to debugger
  | 'failed_session'       // execution session failed — has remoteStatusDetail
  | 'stalled_session'      // dispatched/running beyond the stale threshold
  | 'uncollected_session'  // awaiting_collection — result sitting unreviewed
  | 'remote_pending'       // cancelled but backend may still be running ($)
  | 'pending_approval'     // decisions blocking the team
  | 'ready_task'           // pending task, deps met, nobody running it
  | 'paused_agent';        // agent paused while holding pending work

export interface Advisory {
  id: string;
  severity: AdvisorySeverity;
  kind: AdvisoryKind;
  title: string;
  detail: string;
  refs: { taskId?: string; sessionId?: string; approvalId?: string; agentId?: string };
  /** What the Founder could do — phrased as a suggestion, never auto-run. */
  suggestedAction: string;
}

export interface TeamMessage {
  id: string;
  projectId: string;
  kind: TeamMessageKind;
  actor: string;
  content: string;
  refs: {
    handoffId?: string; taskId?: string; eventType?: string;
    /** Backend-run settle notices link back to their run + session. */
    runId?: string; sessionId?: string;
  };
  createdAt: string;
}

// ── Usage & budget (Blueprint V1 Phase 4) ───────────────────────────────────
// The ledger records what the provider actually reported (actual), a
// computed estimate only when the pricing basis is known (estimated), or
// marks the metric unavailable — estimates are never labelled actual.

export type MetricSource = 'actual' | 'estimated' | 'unavailable';
export type UsageKind = 'llm_tokens' | 'devin_acu' | 'session_count';

export interface UsageRecord {
  id: string;
  projectId: string | null;
  agentId: string | null;
  conversationId: string | null;
  taskId: string | null;
  executionSessionId: string | null;
  provider: string;
  model: string | null;
  kind: UsageKind;
  inputTokens: number | null;
  outputTokens: number | null;
  /** Provider-specific units — ACU for Devin. */
  units: number | null;
  metricSource: MetricSource;
  /** Only when a pricing basis is known — never fabricated. */
  costEstimate: number | null;
  createdAt: string;
}

// ── Project repository registry (Phase 7) ──────────────────────────────────
// Execution sessions may only target repositories the Founder registered —
// a session can never be pointed at an arbitrary local path or repo.
export interface ProjectRepository {
  id: string;
  projectId: string;
  name: string;
  /** 'local_path' — absolute filesystem path (Orca worktree source);
   *  'git_remote' — host/repo URL (future remote backends). */
  kind: 'local_path' | 'git_remote';
  /** The bridge-facing locator: absolute path or git URL. */
  locator: string;
  isDefault: boolean;
  createdAt: string;
}

export interface BudgetPolicy {
  id: string;
  scope: 'agent' | 'task' | 'project' | 'devin_sessions';
  scopeId: string;
  metric: 'total_tokens' | 'acus' | 'sessions' | 'cost';
  maxValue: number;
  createdAt: string;
}

// ── Per-agent Devin usage (Devin-agent-runtime) ─────────────────────────────
// Internal ACU allocation per agent — distinct from the Devin account's
// real quota, which the API does not expose (see GET /api/usage/devin).
export interface AgentUsageSummary {
  agentId: string;
  agentName: string;
  /** ACU allocated by Founder policy (scope 'agent', metric 'acus').
   *  null = no agent-level budget set. */
  allocatedAcu: number | null;
  /** Provider-confirmed ACU consumption (metric_source 'actual') across
   *  ALL projects — agent budgets are agent-scoped, so this is always the
   *  cross-project figure the budget guard enforces. */
  usedAcu: number;
  /** In-flight reservations held against this agent's budget. */
  reservedAcu: number;
  /** allocated - used - reserved; null when unallocated. */
  remainingAcu: number | null;
  /** When a project filter is applied: this project's share of the
   *  agent's confirmed spend / holds — display detail, not enforcement. */
  projectUsedAcu?: number;
  projectReservedAcu?: number;
  activeSessions: number;
  tasks: { completed: number; failed: number; running: number };
}
