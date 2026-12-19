# Implementation Plan — Milestones

No milestone counts as done without runnable evidence.

## M1 — Core Workspace ✅ implemented

- Monorepo: `apps/server` + `apps/web` + `packages/shared` (npm workspaces).
- Domain model + enforced task state machine (`packages/shared` +
  `TaskService`), dependency gating, cycle detection.
- Seeded agent registry (orchestrator, research, architect, builder,
  debugger, evaluator) with capability allowlists.
- Projects/tasks CRUD over REST, node:sqlite persistence with migrations.
- Shared workspace: `data/workspaces/<projectId>/` skeleton, artifact
  registry + `artifact_versions` history, path-boundary enforcement.
- Approval queue: every `review` opens a `task_review`; approve/reject/
  changes-requested drives the task. Double-decide rejected.
- Append-only event log → project + task activity feeds.
- UI: Dashboard, Task Board (+ create/edit modals), Agent Team, Workspace
  browser/editor, Approvals, Activity.

**DoD (verified):** create project + tasks, assign agents, move tasks through
the lifecycle (blocked by unfinished deps), write/version artifacts, and
complete work only through approval — all persisted, no LLM.

## M2 — Agent Runtime ✅ done

- `LLMProvider` interface + DemoProvider (labelled synthetic output) +
  OpenAI-compatible adapter behind env config.
- Prompt manager, context builder (project brief + relevant artifacts),
  tool registry, bounded executor (max iterations/time), execution traces.
- "Run agent on task" action producing real artifacts + trace events.
- Per-agent capability enforcement on tool calls.

**DoD:** one agent receives a task, calls one allowlisted tool, writes an
artifact, leaves a full trace in `logs/agent-traces/`. **Met** — verified by
`apps/server/src/runtime/engine.test.ts` and a live smoke run (2026-12-19):
demo run → `workspace.list_files` → `artifact.write` → task auto-`review` +
approval; capability denial aborts honestly.

## M3 — First Agent Team ✅ done

- Research → Architect → Builder pipeline, in that order, each producing its
  mandated artifact set. Human approval gate between phases.

**Met** (2026-12-19): `POST /api/projects/:id/scaffold` creates the chained
task triple; `buildRunContext` inlines dependency-task artifacts (capped)
into the run prompt so downstream agents actually see upstream deliverables;
per-task run lock prevents concurrent runs; approval gate between phases is
enforced by the existing dependency machine (dep must be `completed`, which
requires approval). Covered by `engine.test.ts` scaffold + context tests.

## M4 — Quality System ✅ done

- Debugger + Evaluator agents, failure detection, bounded retry loop,
  regression evidence in `testing/`.

**Met** (2026-12-19): failed runs flip tasks to `failed` with run+trace
evidence; `POST /api/runs/:id/escalate` routes a failure to the Debugger with
the evidence embedded; `POST /api/tasks/:id/evaluate` routes reviewed work to
the Evaluator; retry bounded at 3 (`RETRY_EXHAUSTED`). Covered by
`runtime/quality.test.ts` + evaluate tests in `engine.test.ts`.

## M5 — Orchestrator

- Automatic decomposition from a goal, routing, dependency-graph execution,
  `needs_approval` surfacing, progress reporting.

## M6 — Production Readiness

- Security review, error-handling sweep, perf check, UI polish, full test
  suite, docs sync.

## Technical risks

| Risk | Mitigation |
|---|---|
| `node:sqlite` API stability | single access point in `db/database.ts`; swap to better-sqlite3 if needed |
| Vite can't resolve `node:sqlite` under vitest | loaded via `createRequire` (already handled) |
| Windows path handling in workspace boundary | `path.resolve` + prefix check + `PATH_ESCAPE` tests |
| Scope creep into M2+ during M1 | capability allowlist is data, executor deferred |
