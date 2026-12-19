# STATUS — Solo Hackathon OS

> **Read this file first when reopening the project.**
> Update it before pausing: what was done, what's next, any open questions.
> Last updated: 2026-12-19 (end of M4)

## Where we are

**M1 — Core Workspace ✅** · **M2 — Agent Runtime ✅** · **M3 — First Agent Team ✅**
**M4 — Quality System: DONE ✅**

Verified working: 35 tests green (9 `shared` + 26 `server`), typecheck + build
clean. M4 adds:

- **Failure detection** — a failed/timeout run now flips the task to `failed`
  (was silently left `in_progress`), with run record + trace as evidence.
- **Bounded retry** — `failed` tasks can be re-run (→ pending → in_progress)
  up to 3 failed runs, then `RETRY_EXHAUSTED` 409.
- **Escalation** — `POST /api/runs/:id/escalate` creates a `debugger` task
  carrying the run id, error, summary, trace path (UI: "Escalate to Debugger"
  button on failed runs).
- **Evaluation** — `POST /api/tasks/:id/evaluate` creates an `evaluator` task
  dependent on the reviewed/completed task (UI: "Evaluate" button).
- **Debugger capability fix** — migration v3 grants `artifact.write` so RCA /
  fix reports can be written (seed updated too).
- `buildApp`/`buildServices` accept an optional provider override — tests
  drive failure paths through the real API with a throwing stub.

## What was built in M2

- `runtime/providers/types.ts` — `LLMProvider` interface (generate/messages/toolCalls)
- `runtime/providers/demo.ts` — deterministic demo: list → write role artifact →
  final summary; every output carries a `DEMO MODE` banner; aborts honestly on
  denied tool calls
- `runtime/providers/openai.ts` — OpenAI-compatible adapter (`SHOS_LLM_BASE_URL`
  + `SHOS_LLM_API_KEY` + `SHOS_LLM_MODEL`, keys server-side only)
- `runtime/prompts.ts` — per-role system prompts + per-role output paths
- `runtime/tools.ts` — tool registry: `workspace.list_files`,
  `workspace.read_file`, `artifact.write`; per-agent `capabilities` gate;
  artifact.write creates-or-versions via ArtifactManager. **No shell, ever.**
- `runtime/engine.ts` — `AgentRunner`: context → LLM → tool loop, bounded by
  `MAX_ITERATIONS=10` and `TIMEOUT_MS=120s`; trace steps recorded; run finishes
  `completed|failed|timeout`; pushes task to `review` only when a real artifact
  was written
- `domain/runs.ts` — `agent_runs` table (migration v2) + trace read/write
- `routes/runtime.ts` — `GET /api/runtime/provider`, `POST /api/tasks/:id/run`,
  `GET /api/tasks/:id/runs`, `GET /api/projects/:id/runs`, `GET /api/runs/:id`
  (includes parsed trace)
- Web: `▶ Run <agent>` button in TaskModal (pending/in_progress, non-human
  assignee), run history with summary + trace indicator, DEMO/MODEL badge on
  Agents page

## What's next — M5: Orchestrator

Ordered checklist (see `docs/milestones.md`):

- [ ] Orchestrator agent: automatic decomposition — `POST /api/projects/:id/decompose { goal }` → creates the task graph (beyond the fixed scaffold)
- [ ] Routing: orchestrator decides which agent gets each subtask
- [ ] Dependency-graph execution helper: "run next ready task(s)" — walk the graph, respect deps + approvals
- [ ] `needs_approval` surfacing for high-risk orchestrator actions
- [ ] Progress reporting → `reports/progress-report.md`
- [ ] **DoD:** a multi-step workflow runs end-to-end with trace, artifacts and human approvals

Key design point: orchestrator currently has NO workspace/artifact
capabilities — decomposition is a task-graph action, probably a service-level
method (like scaffold) rather than an agent run. Decide: orchestrator as a
real agent that *proposes* a task graph (parsed from its artifact/output),
vs. deterministic decomposer. Likely hybrid: agent proposes → human approves
→ tasks created.

## How to resume

```bash
cd "solo-hackathon-os"
npm install            # if needed
npm test               # expect 35 green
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
| Wiring | `apps/server/src/services.ts` |
| DB schema + migrations (v2: agent_runs) | `apps/server/src/db/database.ts` |
| Agent runtime | `apps/server/src/runtime/` |
| Workspace boundary | `apps/server/src/workspace/workspace.ts` |
| API routes | `apps/server/src/routes/*.ts` |
| UI store/API client | `apps/web/src/store/useApp.ts`, `src/api/client.ts` |
| Design docs | `docs/architecture.md`, `docs/milestones.md`, `docs/decisions.md` |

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
- Workspace paths always resolve inside `data/workspaces/<projectId>/`.
- `node:sqlite` is loaded via `createRequire` in `db/database.ts` (Vite 5
  can't resolve it directly).

## Open questions for Human Lead

- `docs/decisions.md` — 11 decisions pending sign-off (workspaces layout,
  node:sqlite, no-auth localhost, mandatory review gate, etc.). Revert any
  you disagree with.
- Demo Mode is honest but content-free — worth wiring a real provider
  (`SHOS_LLM_*`) soon; the whole pipeline already works with it.
