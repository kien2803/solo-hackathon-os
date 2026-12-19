# STATUS — Solo Hackathon OS

> **Read this file first when reopening the project.**
> Update it before pausing: what was done, what's next, any open questions.
> Last updated: 2026-12-19 (end of M2)

## Where we are

**Milestone 1 — Core Workspace: DONE ✅** (commit `6a64268`)
**Milestone 2 — Agent Runtime: DONE ✅**

Verified working: 27 tests green (9 `shared` + 18 `server`), `npm run typecheck`
clean, `npm run build` clean, live smoke test passed end-to-end:
`POST /api/tasks/:id/run` → demo provider → `workspace.list_files` →
`artifact.write` → real file + artifact registry entry + version → task auto
→ `review` → approval opened → full trace at `logs/agent-traces/<runId>.json`.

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

## What's next — M3: First Agent Team

Ordered checklist (see `docs/milestones.md`):

- [ ] Research Agent produces a real `research-report.md` from a project goal
      (needs a real provider configured, or accept demo-labelled output)
- [ ] Architect Agent reads research artifact → `implementation-plan.md`
- [ ] Builder Agent executes an approved plan task → code + report
- [ ] **DoD:** user sets a goal → Research reports → Architect plans →
      Builder implements one approved task, with artifacts + approvals at
      each gate

Likely gaps to close in M3: context builder should feed *relevant artifacts*
(not just task fields) into prompts; role output paths may need to vary per
task; run concurrency/serialization rules.

## How to resume

```bash
cd "solo-hackathon-os"
npm install            # if needed
npm test               # expect 27 green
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
