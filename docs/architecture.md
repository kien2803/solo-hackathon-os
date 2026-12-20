# Phase B — Architecture

## System shape

```
┌─────────────────────────────────────────────────────────┐
│ apps/web (React SPA) — Engineering Command Center        │
│  Dashboard · Task Board · Agents · Workspace · Activity  │
│  Approvals                                               │
└──────────────────────┬──────────────────────────────────┘
                       │ REST /api/* (JSON, Vite proxy)
┌──────────────────────▼──────────────────────────────────┐
│ apps/server (Fastify, TypeScript, port 3210)             │
│  services.ts wires the domain:                           │
│   AgentRegistry · ProjectService · TaskService           │
│   ArtifactManager · ApprovalManager · EventLog           │
│   WorkspaceManager (all file I/O, path boundary)         │
│  ┌───────────────────────────────────────────────────┐  │
│  │ Execution Engine (M2+)                             │  │
│  │  Orchestrator → AgentRegistry → ContextBuilder    │  │
│  │  → LLMProvider (adapter) → ToolRegistry/Executor  │  │
│  │  → StateManager → EventLog → ArtifactManager      │  │
│  │  → ApprovalManager                                │  │
│  └───────────────────────────────────────────────────┘  │
│  Persistence: node:sqlite (data/shos.db, migrations)     │
│  Workspace FS: data/workspaces/<projectId>/...           │
└─────────────────────────────────────────────────────────┘
                ▲
│ packages/shared — types + pure task status machine,      │
│ imported by both server and web (no I/O)                 │
└─────────────────────────────────────────────────────────┘
```

Milestones 1–2 deliver the shell: real persistence, real tasks, real artifacts,
real approvals, and the engine skeleton with a Demo provider. Milestones 3–5
fill in agents and orchestration.

## Monorepo layout

```
solo-hackathon-os/
├── apps/
│   ├── server/   @shos/server — Fastify API + domain services + node:sqlite
│   └── web/      @shos/web    — React SPA, talks only over /api
├── packages/
│   └── shared/   @shos/shared — domain types + pure status machine
├── docs/
├── data/
│   ├── shos.db                 — SQLite (gitignored)
│   └── workspaces/<projectId>/ — per-project shared workspace (gitignored)
```

## Domain model (`packages/shared/src/types.ts`)

- **Project** — id, name, goal, description, status, timestamps.
- **AgentTask** — master-prompt interface: `status` lifecycle
  `pending → in_progress → review → completed` plus `blocked`, `failed`,
  `needs_approval`, `cancelled`; `priority`, `dependencies`,
  `acceptanceCriteria`, `artifacts`.
- **Agent** — id, name, role, description, capabilities (tool allowlist for
  the executor), model, status, currentTaskId. Seeded Dreamer roster:
  `orchestrator` (Chief of Staff), `research` (Product Strategist),
  `innovator` (Innovation Researcher), `architect` (Solution Architect),
  `builder` (MVP Builder), `evaluator` (Critic / Jury Reviewer), `debugger`.
  IDs are stable; migration v4 upgrades existing databases in place.
- **Artifact** — id, projectId, path (inside workspace), name, type,
  ownerAgent, version, status, sourceTaskId, timestamps. Files live under
  `data/workspaces/<projectId>/`; `artifact_versions` table keeps the
  full history (version, note, created_by, created_at).
- **ActivityEvent** — append-only audit: actor, type, message, data, taskId.
  Every mutation emits one; `GET /api/tasks/:id/events` and
  `GET /api/projects/:id/events` expose it.
- **ApprovalRequest** — id, projectId, taskId, type (`task_review` …), title,
  description, risk, payload, status `pending | approved | rejected |
  changes_requested`, requestedBy/resolvedBy/resolution.

## Task state machine (`packages/shared/src/status-machine.ts`)

Legal transitions are enforced twice: pure `canTransition` in shared (UI can
mirror it) and again in `TaskService.transition` (the authority).

- `pending → in_progress` only when **all dependencies are `completed`** —
  otherwise `DEPENDENCIES_NOT_MET` (409) listing what's unfinished.
- `in_progress → review` submits work. **Every** review entry creates a
  `task_review` ApprovalRequest — completion is never self-declared.
- `review → completed` happens **only** inside `ApprovalManager.decide('approved')`.
  `rejected` or `changes_requested` return the task to `in_progress`.
- `in_progress → blocked | failed | needs_approval`; `failed | blocked →
  pending` on retry; `cancelled → pending` allowed.
- Agent `currentTaskId`/`status` bookkeeping happens on transitions.
- Dependency cycles rejected on create/update (`DEPENDENCY_CYCLE`).

## Workspace boundary (`apps/server/src/workspace/workspace.ts`)

`WorkspaceManager` is the only file I/O path:

1. Project ids must match `^[a-zA-Z0-9_-]+$`; every path resolves inside
   `data/workspaces/<projectId>/` — `..` escapes → `PATH_ESCAPE` (403).
2. `seedProject` creates the Dreamer layout (`project/`, `research/`,
   `innovation/`, `product/`, `architecture/adr/`, `implementation/…`,
   `testing/…`, `logs/…`, `reports/`, `pitch/`, `submission/`) plus seed docs
   (overview, goals, requirements, constraints) and starter templates under
   `templates/` for the four mandated deliverables.
3. 512 KB per-file limit; writes create parent dirs; symlinked path
   components are rejected (`SYMLINK_NOT_ALLOWED`) and skipped by `listFiles`.

## Security boundaries

- No shell execution in M1–M2. The M3+ Tool Executor will be an allowlist of
  typed tools gated by each agent's `capabilities` — never `exec`.
- API keys via env vars only; the web bundle never sees them.
- `node:sqlite` loaded via `createRequire` in `db/database.ts` — single
  access point, swappable, and invisible to Vite's builtin resolution.
- Route-level JSON Schema validation on writes; prepared statements only;
  `DomainError` carries `{ code, statusCode, details }` → clean HTTP errors.

## REST API surface

```
GET/POST  /api/projects                      GET/PATCH  /api/projects/:id
GET       /api/projects/:id/files            GET        /api/projects/:id/file?path=
GET       /api/projects/:id/events           GET        /api/projects/:id/approvals
GET/POST  /api/projects/:id/tasks            GET/PATCH  /api/tasks/:id
POST      /api/tasks/:id/status              GET        /api/tasks/:id/events
GET/PATCH /api/agents[/:id]
GET/POST  /api/projects/:id/artifacts        GET        /api/artifacts/:id (+content)
PUT       /api/artifacts/:id/content         PATCH      /api/artifacts/:id
GET       /api/artifacts/:id/versions
POST      /api/approvals/:id/decide          GET        /api/health

# Provider — routes/provider.ts (M8a)
GET       /api/runtime/provider              POST       /api/runtime/provider/check

# Workflow — routes/workflow.ts (M3, M5–M7)
POST      /api/projects/:id/scaffold         POST       /api/projects/:id/dreamer-kickoff
POST      /api/projects/:id/run-next         POST       /api/projects/:id/decompose
POST      /api/projects/:id/progress-report  POST       /api/projects/:id/readiness-report

# Runs — routes/runs.ts (M2, M4)
POST      /api/tasks/:id/run                 GET        /api/tasks/:id/runs
GET       /api/projects/:id/runs             GET        /api/runs/:id
POST      /api/runs/:id/escalate             POST       /api/tasks/:id/evaluate

# Evidence — routes/evidence.ts (M7)
GET/POST  /api/projects/:id/evidence         PATCH      /api/evidence/:id
```

`run-next` and the UI's Overview next-step card share ONE eligibility rule —
`findReadyTask` in `packages/shared/src/next-action.ts` (pending +
agent-assigned + all deps completed). The Overview's whole next-action
selector (`deriveNextAction`: decisions → failures → start → run →
in-progress → readiness → up-to-date) lives there too, so client and
server can never disagree about what is runnable.

`dreamer-kickoff { goal? }` creates the five-stage Dreamer chain
(Product Strategist → Innovation Researcher → Solution Architect →
MVP Builder → Critic) with cumulative ancestor dependencies; it is
idempotent on a `[dreamer:*]` marker stored in task descriptions.
`run-next` executes at most one pending task whose dependencies are all
`completed` — `NO_READY_TASK` (409) when the approval gate blocks progress.

`decompose { goal? }` asks the Orchestrator for a task graph: the provider's
JSON plan is validated in `runtime/plan.ts` (roster agent IDs plus `human`
for Human-Lead-only work, backward-only dependency indices, acyclicity,
≥1 acceptance criterion, ≤ 10 tasks) — invalid output → `BAD_PLAN` (400)
with no side effects. Re-decomposing a goal that already has a pending
proposal returns the existing approval instead of queueing a duplicate.
A valid plan is stored as a `plan_proposal` approval carrying the task list
in its payload;
`decide('approved')` materializes the graph (index deps mapped to real IDs,
`plan.proposed` / `plan.executed` events; a partial failure appends
`plan.execute_failed` while the human's decision stands). Plans never
auto-execute — the approval gate is the only path to task creation.

`progress-report` is deterministic — `domain/progress.ts` aggregates real
tasks, approvals, artifacts, runs and evidence (blocked work names its
unmet dependencies, unverified evidence lands under honesty notes, Demo
Mode is labelled) and versions `reports/progress-report.md` under
`agent:orchestrator`.

`evidence` is the register behind every pitch claim (M7): `verified`
requires a source, non-human actors can only record `unverified`/`unknown`,
and `refuted` replaces deletion. The `evidence.record` tool lets runs log
claims — verification stays a human decision. `readiness-report` runs
`domain/readiness.ts`: a deterministic rubric (mandated deliverables,
evidence coverage, open approvals, unfinished tasks) producing
`ready | needs_work | not_ready` and versioning
`submission/readiness-report.md` + `submission/demo-checklist.md`, whose
fallback plan names every unverified `demo_assertion`.

## Data flow

UI → REST → route schema validation → domain service (state machine check,
workspace write, version row, event append) → response. Cross-service cycles
(tasks↔approvals↔artifacts) are broken by post-construction wiring in
`services.ts`.

## Assumptions made (non-essential choices)

- **Single-user, local-first**: no auth; server binds to localhost.
- **`node:sqlite`** over better-sqlite3: zero native builds on Windows.
- **REST + polling**, no websockets in M1; SSE when live agent output matters.
- **English UI**; Academy stays Vietnamese — different audiences.
- **Mandatory review gate on every task** (not opt-in) — matches "the
  Orchestrator must not mark a task complete on an agent's say-so."
