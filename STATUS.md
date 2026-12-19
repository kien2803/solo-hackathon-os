# STATUS — Solo Hackathon OS

> **Read this file first when reopening the project.**
> Update it before pausing: what was done, what's next, any open questions.
> Last updated: 2026-12-19 (end of M1)

## Where we are

**Milestone 1 — Core Workspace: DONE ✅** (commit `6a64268`)

Verified working: 22 tests green (9 `shared` + 13 `server`), `npm run typecheck`
clean, `npm run build` clean, live API smoke test passed (dependency gating,
approval-gated completion, artifact versioning, path-escape rejection).

## What's next — M2: Agent Runtime

Ordered checklist (see `docs/milestones.md` for DoD):

- [ ] `LLMProvider` interface + `DemoProvider` — returns clearly-labelled
      synthetic output when no API key configured; never fakes a real call
- [ ] OpenAI-compatible provider adapter behind env vars
      (`SHOS_LLM_BASE_URL`, `SHOS_LLM_API_KEY`, `SHOS_LLM_MODEL`) — keys
      server-side only
- [ ] Prompt manager + context builder (project brief + relevant artifacts)
- [ ] Tool registry + bounded executor: allowlisted typed tools, per-agent
      `capabilities` gate (already seeded on Agent), max iterations +
      timeout + stop conditions — **no shell exec, ever**
- [ ] Execution traces → `logs/agent-traces/` in the project workspace +
      events in the feed
- [ ] "Run agent on task" API action + UI trigger on Task Board / Task modal
- [ ] **DoD:** one agent receives a task, calls one allowlisted tool, writes
      a real artifact, leaves a full trace

## How to resume

```bash
cd "solo-hackathon-os"
npm install            # if needed
npm test               # expect 22 green
npm run dev:server     # API → http://127.0.0.1:3210
npm run dev:web        # UI  → http://localhost:5173
```

## Key map

| What | Where |
|---|---|
| Task state machine (pure) | `packages/shared/src/status-machine.ts` |
| Domain types | `packages/shared/src/types.ts` |
| Domain services | `apps/server/src/domain/*.ts` |
| Wiring | `apps/server/src/services.ts` |
| DB schema + migrations | `apps/server/src/db/database.ts` |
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
  gated by `agent.capabilities`.
- Workspace paths always resolve inside `data/workspaces/<projectId>/`.
- `node:sqlite` is loaded via `createRequire` in `db/database.ts` (Vite 5
  can't resolve it directly).

## Open questions for Human Lead

- `docs/decisions.md` — 11 decisions pending sign-off (workspaces layout,
  node:sqlite, no-auth localhost, mandatory review gate, etc.). Revert any
  you disagree with.
