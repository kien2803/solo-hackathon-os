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

## M5 — Dreamer Workflow Foundation ✅ done

Solo Hackathon OS is now a Dreamer Product Execution OS: the team helps the
Human Lead move from an industry problem to a defensible proposal, scoped
MVP, evidence, and a demo — see the upgrade spec
(`docs/DREAMER_UPGRADE_PLAN.md` in the upgrade pack).

- Dreamer roster: `research`→Product Strategist, `innovator`→Innovation
  Researcher (new), `architect`→Solution Architect, `builder`→MVP Builder,
  `evaluator`→Critic / Jury Reviewer, `debugger` on call, `orchestrator`
  coordinating. IDs preserved; migration v4 upgrades existing DBs.
- New role prompts + mandated artifact paths (`research/problem-brief.md`,
  `innovation/solution-concept.md`, `architecture/solution-architecture.md`,
  `implementation/mvp-build-plan.md`, `testing/jury-review.md`).
- Workspace skeleton extended (`innovation/`, `product/`, `pitch/`,
  `submission/`, `implementation/tickets/`) + starter templates under
  `templates/`; symlinked path components rejected.
- `POST /api/projects/:id/dreamer-kickoff` — idempotent five-stage chain;
  every stage depends on all ancestors so the Critic receives all upstream
  artifacts in context.
- `POST /api/projects/:id/run-next` — runs at most one ready task;
  `NO_READY_TASK` while the approval gate blocks.
- Fixed `.gitignore` `workspace/` → `/workspace/` — the pattern was hiding
  `apps/server/src/workspace/` from git (module missing on clones).
- UI: "Start Dreamer workflow" on Task Board, per-role deliverable badges on
  Agent Team, Demo Mode warning on the board.

**Met** (2026-12-20): covered by `src/dreamer.test.ts` — roster seed,
migration path, workspace skeleton, kickoff graph + idempotency + 404/400,
run-next gating, critic receiving all four upstream artifacts, and the
tool allowlist containing no shell/eval/exec.

## M6 — Orchestrator and progress view ✅ done

- `POST /api/projects/:id/decompose` — the Orchestrator proposes a task
  graph via the LLM provider; `runtime/plan.ts` validates it (roster agent
  IDs plus `human` for Human-Lead-only work, backward dependency indices,
  acyclicity, criteria, ≤ 10 tasks) → `BAD_PLAN` with zero side effects on
  any violation. Idempotent: re-decomposing a goal with a pending proposal
  returns the existing approval.
- Valid plans become `plan_proposal` approvals (risk `medium`, full task
  list in payload, DEMO warning in demo mode). `decide('approved')`
  materializes the graph — index deps mapped to real task IDs,
  `plan.proposed`/`plan.executed` events, `plan.execute_failed` on partial
  failure. Plans never auto-execute.
- `POST /api/projects/:id/progress-report` — deterministic
  `domain/progress.ts` aggregates tasks/approvals/artifacts/runs →
  versioned `reports/progress-report.md`; blocked work names its unmet
  dependencies, unknowns and Demo Mode are labelled.
- `needs_approval` surfacing: the proposal itself IS the surfacing — every
  orchestrator-proposed change sits in the Approval Center until a human
  decides; `run-next` reports `NO_READY_TASK` while approvals block.
- UI: "◈ Propose plan" / "▶ Run next" / "⟳ Progress report" on Task Board;
  approval button labels distinguish `task_review` from other types.

**Met** (2026-12-20): covered by `src/orchestrator.test.ts` — proposal →
approval → materialization, rejection leaves zero tasks, malformed/unknown-
agent/forward-dep/criteria-free plans all 400 `BAD_PLAN`, full e2e
(decompose → approve → run-next × 3 → approve each → completed → progress
report), and report versioning + blocked-work labelling.

## M7 — Evidence and submission readiness ✅ done

- **Evidence register** (`evidence` table, migration v5; `EvidenceItem` in
  shared types): kinds `claim | observation | benchmark | demo_assertion`,
  statuses `unverified | verified | refuted | unknown`. Invariants enforced
  in `domain/evidence.ts`: `verified` requires a source; non-human actors
  can only record `unverified`/`unknown` — verification is a human decision.
  No DELETE — refuted entries stay as audit trail.
- `GET/POST /api/projects/:id/evidence` (kind/status filters) +
  `PATCH /api/evidence/:id`.
- `evidence.record` tool — producing agents log claims during runs; the
  tool only emits `unverified`/`unknown`, so agents cannot self-verify.
- `POST /api/projects/:id/readiness-report` — deterministic
  `domain/readiness.ts` rubric (5 mandated deliverables, evidence coverage,
  open approvals, unfinished tasks) → verdict `ready | needs_work |
  not_ready`; versions `submission/readiness-report.md` +
  `submission/demo-checklist.md` (fallback plan names every unverified
  demo_assertion). `readiness.reported` event carries the verdict.
- Progress report now includes the evidence snapshot and lists
  unverified/unknown records under "Unknowns / honesty notes" — every claim
  in reports traces to an evidence id or is labelled.
- UI: Evidence page (record/filter/verify/refute), "✓ Readiness" buttons.

**Met** (2026-12-20): covered by `src/evidence.test.ts` — record/validate/
verify/refute, filters, agent-recorded evidence landing as `unverified`
through the real engine path, bare-project `not_ready` verdict, artifact
versioning, demo-checklist fallback naming, progress-report integration.

## M8 — Production hardening

- [x] **Provider preflight** — `POST /api/runtime/provider/check` sends one
  fixed, tool-free request (`Reply with exactly: SHOS_PROVIDER_OK`,
  temperature 0) and reports `ok + latencyMs`. Demo Mode is reported as
  *not tested* (`demo: true`), never as a success; upstream error bodies
  are masked server-side; a single-flight lock rejects concurrent checks
  (`PROVIDER_CHECK_ACTIVE` 409). UI: "Test provider connection" on Agent
  Team → `CONNECTED | DEMO — NOT TESTED | NOT CONNECTED` + latency.
  Covered by `src/runtime/provider.test.ts` (demo skip, fixed-request +
  latency, error masking — no upstream detail in the response).
- [ ] Provider config, request observability, rate limits, error UX.
- [ ] Code-editing integration only with explicit scoped permissions,
  diffs, tests, human approval. No shell access as a shortcut.

## M9 — Founder onboarding & first-run experience ✅ done

- `SetupGuide` (`components/SetupGuide.tsx`) — a four-step checklist with
  live status, shown in place of the empty state for first-time users and
  always reachable via `/setup` or the sidebar "Setup guide" link.
- Steps and their labels (plain language, no internals): **1** app
  reachable (`api.health()` → CONNECTED / NOT CONNECTED + recovery hint
  and retry); **2** AI provider (providerInfo + the existing preflight —
  DEMO MODE shows the three `SHOS_LLM_*` variables and explains they live
  on the server; real provider offers "Test connection" with latency and
  an honest scope note that it verifies one fixed request, not agent
  compatibility); **3** first project (reuses `NewProjectModal`, name +
  goal required); **4** start the team (COMPLETED when the project has
  `[dreamer:*]` tasks; otherwise guides to the Overview's existing
  "Start Dreamer workflow" button — never auto-runs anything).
- Dismiss/revisit: `guideDismissed` persisted in the Zustand store (a UI
  preference, not project data); "Skip setup" on the guide, "Show setup
  guide" on the welcome screen, "Setup guide" in the sidebar (→ `/setup`
  when a project is selected, reopens the guide otherwise). The guide
  never blocks existing pages.
- No new endpoints, migrations, agent capabilities, or credentials in the
  browser — frontend only, all APIs reused.

**Met** (2026-12-20): typecheck + build + 76 tests green. Manual QA per
the 10-scenario checklist (server down, demo, real-ok, real-fail,
first-run, create, overview, kickoff, existing-user, reload-persistence)
— the logic-level paths are exercised in code review; there is no web
test runner in the repo yet.

## Technical risks

| Risk | Mitigation |
|---|---|
| `node:sqlite` API stability | single access point in `db/database.ts`; swap to better-sqlite3 if needed |
| Vite can't resolve `node:sqlite` under vitest | loaded via `createRequire` (already handled) |
| Windows path handling in workspace boundary | `path.resolve` + prefix check + `PATH_ESCAPE` tests |
| Scope creep into M2+ during M1 | capability allowlist is data, executor deferred |
