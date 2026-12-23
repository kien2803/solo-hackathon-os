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

Base Solutions is now a Dreamer Product Execution OS: the team helps the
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

## M9.1 — Reliability fixes

- Agent runs are asynchronous: `POST /api/tasks/:id/run` and
  `POST /api/projects/:id/run-next` return `202` with the `AgentRun`
  record while the engine drives the loop in the background; clients poll
  `GET /api/runs/:id`. Removes the ~120 s blocking request.
- Setup guide retry is a real retry: "Try again" re-checks both the app
  health AND the provider info, not just the health probe.
- Demo-vs-real is explicit everywhere results are shown: run records carry
  `demo`, execution sessions carry `backend`, UI badges both.
- First web test suite (vitest): store behaviour with a mocked API plus
  the pure setup-status derivation — runs under `npm test` with the rest.

**DoD:** a run returns immediately at 202 and finishes in the background;
no regressions in the server suite; `npm test` covers the web package.

## M10 — Orca execution bridge

- `execution_sessions` table (migration v6) + `domain/executions.ts` —
  durable record of every task handoff to an external coding agent.
- `ExecutionBridge` interface (`runtime/exec/bridge.ts`) with two
  implementations: `OrcaBridge` (server-side `orca` CLI calls —
  `orchestration task-create` → `worker-start` → `worker-show`/`worker-read`
  → `worker-release`/`worker-stop`) and `DemoExecutionBridge` (labelled
  simulated result; no real code is touched). `SHOS_EXEC_BACKEND` selects;
  `disabled` rejects every delegation honestly.
- Typed tool `execution.delegate` — capability gated; only `builder`
  holds it (migration v6 + seed). Agents never get a shell: delegation is
  a typed call whose arguments are instructions + context files.
- `POST /api/tasks/:id/delegate` — the human-initiated path into the same
  service; one active session per task (idempotent).
- `GET /api/projects/:id/executions`, `GET /api/executions/:id`
  (auto-refresh from the bridge), `POST /api/executions/:id/collect`,
  `POST /api/executions/:id/cancel`.
- Results never self-complete: `collect` writes the worker output as an
  artifact under `implementation/exec/<sessionId>.md`, records an
  `unverified` evidence observation, emits `execution.collected` — the
  task still waits at `review` for a human decision.

**DoD:** delegate a task → session tracked → collect imports real output
as artifacts + unverified evidence; the approval gate is unchanged.

## M11 — Research intelligence

- `ResearchProvider` interface (`runtime/research.ts`): `search` +
  `fetch`. `DemoResearchProvider` emits clearly labelled synthetic
  results; `BraveResearchProvider` talks to the Brave Search API when
  `SHOS_SEARCH_PROVIDER=brave` + `SHOS_SEARCH_API_KEY` are set.
- Typed tools `research.search` + `research.fetch`, capability
  `research.web` granted to `research` and `innovator` (migration v6 +
  seed). `fetch` is http/https only, size- and time-bounded.
- Citations ride the existing evidence register: agents cite URLs via
  `evidence.record` `source`; prompts updated to require sourced claims.

**DoD:** a research run can search, fetch and cite; demo results are
labelled; no invented sources.

## M12 — Build & verify

- `POST /api/executions/:id/verify` — runs an allowlisted command
  (`SHOS_VERIFY_CMDS`, default `npm test,npm run typecheck,npm run build`,
  plus read-only git inspection) inside the session worktree, bounded by
  `SHOS_VERIFY_TIMEOUT_MS`. Command is exact-matched against the
  allowlist — never free-form shell.
- `collect` also captures `git diff --stat` into the session and the
  result artifact.
- Verify outcome stored on the session (`verify_status`,
  `verify_output` tail) and mirrored into evidence as an `unverified`
  `benchmark` — humans still confirm.

**DoD:** after an Orca session produces code, one call runs the
allowlisted checks and the result is visible on the session + evidence.

## M13 — Founder Command Center

- `/command` page + nav: one place to run the team — next-action card
  (shared selector), pending decisions, live runs, execution sessions
  with collect/verify/cancel actions, agent status strip, failed tasks,
  latest events. Auto-refreshes while open; every action reuses the
  existing APIs — no new decision paths.

**DoD:** a founder can watch the whole team, approve decisions, delegate
and collect execution results from one screen.

---

## Blueprint V1 phases (docs/BLUEPRINT_V1.md)

## Phase 0 — Baseline & integration hardening ✅ done

- Real `orca orchestration` contract verified against runtime v1.4.191 —
  the bridge now creates a **Run** (`run-create`), registers the Task in
  it (`--run`), starts a supervised worker (`worker-start --repo path:…
  --setup run`) and reads the `{ok, result}` envelope correctly (the old
  code read the *request* id as the task id — dispatch could never have
  worked).
- `worker-stop` (confirmed) vs `worker-abandon` (fenced, unconfirmed) —
  `cancel()` records `stopOutcome` in the event; unconfirmed termination
  is never reported as confirmed. `worker-release` runs post-collect.
- Session metadata extended (migration v7): `run_id`, `worktree_id`.
- Env names unified under `SHOS_EXEC_*` (`SHOS_EXEC_ORCA_BIN/AGENT/REPO`);
  backend default `demo`; mutating calls pass `--retry-request` for
  idempotent recovery.

## Phase 1 — Agent Skill Architecture ✅ done

- `skills/` tree: 7 agent packs + 3 shared packs
  (`project-context`, `evidence-standards`, `communication-standards`);
  each has `manifest.json` (id, semver, activation, inputs, workflow,
  outputs, suggestedTools, requiredCapabilities, evaluation criteria)
  + `instructions.md`.
- `SkillRegistry` — loads packs, validates manifests (known tools,
  suggested tool's capability declared), sha256 checksums, upserts the
  `skills` table, seeds `agent_skill_assignments` (migration v8).
- `SkillResolver` — effective tools = ∪suggestedTools ∩ agent.capabilities;
  uncovered requirements surface as warnings on the resolved set and in
  the `agent.run_started` event. Skills never self-grant.
- Engine consumes resolved instructions + tools; unassigned agents fall
  back to the legacy prompt + full allowlist.
- API: `GET /api/skills`, `GET /api/agents/:id/skills` (assignments +
  resolved), `POST/DELETE /api/agents/:id/skills`. `SHOS_SKILLS_DIR`
  overrides the pack root.

**DoD:** all seven agents have versioned skill packs; tool access is
permission-controlled independently of skills (orchestrator resolves to
zero tools with warnings); 10 new tests green.

## Phase 2 — Agent Chat ✅ done

- `conversations` + `messages` tables (migration v9); messages record
  active skill ids, provider name and usage per agent turn.
- `ConversationService` — create/list/get, `say()` (founder posts →
  agent replies through the resolved skill instructions, no tools in
  chat), `convertToTask()` (idempotent; links task ↔ conversation and
  posts a system note), `archive()`. Paused agents and provider failures
  behave honestly (no fabricated replies).
- `buildChatMessages` context: resolved instructions + chat-mode note +
  project summary + bounded history tail.
- API: `POST/GET /api/projects/:id/conversations`,
  `GET/POST /api/conversations/:id[/messages|/convert-to-task|/archive]`.
- Web: `/chat/:agentId` page — conversation rail, thread with
  provenance (provider/tokens/skills), composer, Convert-to-task;
  💬 Chat button on every agent card.

**DoD:** Founder can chat directly with every agent; conversations are
persistent and auditable; a conversation converts into a real task
governed by the existing run/review flow; 6 new tests green.

## Phase 3 — Team Collaboration ✅ done

- `agent_handoffs` + `team_messages` (migration v10); `handoff.create`
  capability granted to the whole roster — specialists pass work on, the
  Founder decides acceptance (accept optionally spawns the receiver's
  task with full context; `result_task_id` vs origin `task_id`).
- `TeamBoard` — the shared room: founder posts, handoff notices,
  reporter output in one chronological feed.
- `TeamReporter` — read-only service (not an agent): aggregates tasks,
  pending decisions, active sessions, handoffs and recent events into
  the five-section plain-language report (`language=vi` default);
  answers founder questions in place. On-demand only — never per-event.
- `handoff.create` tool for agents; routes under
  `/api/projects/:id/team`, `/api/projects/:id/handoffs`,
  `/api/handoffs/:id/decide`.
- Web: `/team` page — feed, pending-handoff decisions, Generate report,
  founder composer. Nav: Team Chat.

**DoD:** agents hand off with auditable context; team chat reports
meaningful activity in plain language; Founder decides handoff
acceptance; 5 new tests green.

## Phase 4 — Devin & Usage (done)

DevinBridge verified against the Devin API v3 docs (session create /
get / messages / send / terminate; ACU billing via `acus_consumed`).
Confirmation-gated delegate for billed backends, `usage_records` +
`budget_policies` (migration v11), BudgetGuard, `/usage` page.

**DoD:** billed sessions need explicit Founder confirmation; the ledger
labels actual / estimated / unavailable honestly; the budget guard
rejects exceeded policies with 429; 7 new tests green.

## Phase 5 — Professional Workspace (planned)

Three-panel layout, session detail, diff viewer, agent inspector;
Orca worktrees/terminals reused — no IDE rebuild.

## Phase 6 — Integration & regression (planned)

E2E + provider-failure + permissions + persistence + budget tests;
full suite green before release.

## Technical risks

| Risk | Mitigation |
|---|---|
| `node:sqlite` API stability | single access point in `db/database.ts`; swap to better-sqlite3 if needed |
| Vite can't resolve `node:sqlite` under vitest | loaded via `createRequire` (already handled) |
| Windows path handling in workspace boundary | `path.resolve` + prefix check + `PATH_ESCAPE` tests |
| Scope creep into M2+ during M1 | capability allowlist is data, executor deferred |

---

# Roadmap V2 — Founder phases (2026-12-23)

New operating plan after V1 completion + real-Devin validation.
Phase 1 is explicitly high priority.

## R1 — Reliability (high priority)

Fix chat bugs; add PR verification and real Git Diff capture for Devin
sessions; improve session-failure recovery (record the remote reason —
e.g. `suspended/out_of_quota` — instead of an empty failure; surface
retryable vs terminal failures).

## R2 — Agent Intelligence

Higher-quality reasoning, better task decomposition, richer handoffs,
artifact quality evaluation; per-agent skill packs tuned separately.

## R3 — Professional Workspace

Studio polish: real git diffs, test results, CI status, change history;
full observability over the AI workforce.

## R4 — Autonomous Operations

Agents proactively detect next work, propose coordination and report
anomalies — the Founder's approval gate stays.
