# STATUS — Solo Hackathon OS

> **Read this file first when reopening the project.**
> Update it before pausing: what was done, what's next, any open questions.
> Last updated: 2026-12-20 (end of M5)

## Where we are

**M1 — Core Workspace ✅** · **M2 — Agent Runtime ✅** · **M3 — First Agent Team ✅**
**M4 — Quality System ✅** · **M5 — Dreamer Workflow Foundation: DONE ✅**

Verified working: 45 tests green (9 `shared` + 36 `server`), typecheck + build
clean. M5 implements the Dreamer upgrade pack
(`docs/DREAMER_UPGRADE_PLAN.md`):

- **Repo fix** — `.gitignore` `workspace/` → `/workspace/`: the unanchored
  pattern was hiding `apps/server/src/workspace/` so the module never
  reached git and clones couldn't build.
- **Dreamer roster** — `research`→Product Strategist, `innovator`→Innovation
  Researcher (new id), `architect`→Solution Architect, `builder`→MVP Builder,
  `evaluator`→Critic / Jury Reviewer, `debugger`→on-call failure analysis.
  IDs preserved; migration v4 updates existing DBs (insert only when the
  agents table is already populated — seeding owns fresh DBs). Capabilities
  trimmed to the tools that exist (`workspace.read`, `artifact.write`).
- **Prompts + paths** — `runtime/prompts.ts` rewritten per the pack;
  deliverables: `research/problem-brief.md`, `innovation/solution-concept.md`,
  `architecture/solution-architecture.md`, `implementation/mvp-build-plan.md`,
  `testing/jury-review.md`, `testing/failure-analysis.md`,
  `reports/progress-report.md`.
- **Workspace** — skeleton extended (`innovation/`, `product/`, `pitch/`,
  `submission/`, `implementation/tickets/`); starter templates for the four
  deliverables seeded under `templates/`; symlink path components rejected
  (`SYMLINK_NOT_ALLOWED`) and skipped in listings.
- **`POST /api/projects/:id/dreamer-kickoff { goal? }`** — creates the
  five-stage chain; each stage depends on **all** ancestors so the Critic's
  run context inlines every upstream deliverable (`MAX_INLINE` raised to 6,
  total budget 16k chars). Idempotent via `[dreamer:*]` marker in task
  descriptions — repeat calls return `{ created: false, tasks }`.
- **`POST /api/projects/:id/run-next`** — runs at most one pending agent
  task whose deps are all `completed`; `NO_READY_TASK` 409 while the
  approval gate blocks.
- **UI** — "✦ Start Dreamer workflow" + Demo Mode badge on Task Board;
  per-role deliverable shown on Agent Team cards.

## What's next — M6: Orchestrator & progress view

Ordered checklist (see `docs/milestones.md`):

- [ ] Orchestrator proposes a task graph (validate agent IDs, deps, criteria,
      cycles) → human approval → tasks created. Never auto-executes.
- [ ] Progress report generation → `reports/progress-report.md`, built from
      real tasks/approvals/artifacts/runs; blocked work labelled.
- [ ] `needs_approval` surfacing for high-risk orchestrator actions.
- [ ] **DoD:** orchestrator-proposed plan runs end-to-end with trace,
      artifacts and human approvals.

## How to resume

```bash
cd "solo-hackathon-os"
npm install            # if needed
npm test               # expect 45 green
npm run dev:server     # API → http://127.0.0.1:3210
npm run dev:web        # UI  → http://localhost:5173
```

To use a real LLM: set `SHOS_LLM_BASE_URL` (e.g. `https://api.openai.com/v1`),
`SHOS_LLM_API_KEY`, `SHOS_LLM_MODEL` before `dev:server`. Unset → Demo Mode.

## Key map

| What | Where |
|---|---|
| Task state machine (pure) | `packages/shared/src/status-machine.ts` |
| Domain types (+ AgentRun/TraceStep/ProviderInfo) | `packages/shared/src/types.ts` |
| Domain services (+ RunService) | `apps/server/src/domain/*.ts` |
| Agent roster (seed) | `apps/server/src/domain/agents.ts` |
| Wiring | `apps/server/src/services.ts` |
| DB schema + migrations (v4: Dreamer roster) | `apps/server/src/db/database.ts` |
| Agent runtime | `apps/server/src/runtime/` |
| Role prompts + output paths | `apps/server/src/runtime/prompts.ts` |
| Workspace boundary (+ templates) | `apps/server/src/workspace/workspace.ts` |
| Dreamer kickoff + run-next | `apps/server/src/routes/runtime.ts` |
| API routes | `apps/server/src/routes/*.ts` |
| UI store/API client | `apps/web/src/store/useApp.ts`, `src/api/client.ts` |
| Design docs | `docs/DREAMER_UPGRADE_PLAN.md`, `docs/architecture.md`, `docs/milestones.md`, `docs/decisions.md` |

## Invariants — do not regress

- **`completed` is reached only via `ApprovalManager.decide('approved')`**
  (`{viaApproval: true}` internal transition). Direct `review → completed`
  is rejected by the state machine — this was a real bug, fixed in M1.
- Every mutation appends an event; artifacts are real workspace files;
  no LLM call without a configured provider (Demo Mode must label itself).
- No shell execution for agents — tools are an allowlist of typed functions
  gated by `agent.capabilities` (`CAPABILITY_DENIED` on violation).
- Agent runs are bounded: max 10 iterations, 120 s timeout; a run only
  pushes a task to `review` when it actually produced ≥1 artifact.
- The MVP Builder has no code-edit/shell tool — it produces plans and
  coding prompts only and must never claim code was written or tests run.
- No invented evidence: customer claims, API capabilities, competitors and
  metrics must be source-labelled; gaps are marked `unknown`.
- Workspace paths always resolve inside `data/workspaces/<projectId>/`;
  symlinked components are rejected.
- `node:sqlite` is loaded via `createRequire` in `db/database.ts` (Vite 5
  can't resolve it directly).

## Open questions for Human Lead

- `docs/decisions.md` — 11 decisions pending sign-off (workspaces layout,
  node:sqlite, no-auth localhost, mandatory review gate, etc.). Revert any
  you disagree with.
- Demo Mode is honest but content-free — worth wiring a real provider
  (`SHOS_LLM_*`) soon; the whole pipeline already works with it.
