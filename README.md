# Solo Hackathon OS

An AI-powered development team for solo builders. You are the **Human Lead** —
an Orchestrator plus specialized agents (research, architecture, building,
debugging, evaluation) produce **verifiable artifacts** in a shared workspace
under human control.

## Status: Milestone 1 — Core Workspace ✅

Working today (no LLM required):

- Projects with a goal + seeded shared workspace on disk
  (`data/workspaces/<projectId>/`)
- Task management with an **enforced state machine**
  (`pending → in_progress → review → completed`, plus `blocked`, `failed`,
  `needs_approval`, `cancelled`), dependency gating, and cycle detection
- **Evidence-checked completion** — entering `review` always opens a
  `task_review` approval; the only path to `completed` is a human decision in
  the Approval Center (`approved` / `rejected` / `changes_requested`)
- Seeded six-agent registry with per-agent capability allowlists (the tool
  permissions the M2 Tool Executor will enforce)
- Artifact registry: real workspace files + `artifact_versions` history table,
  file-size and path-boundary enforcement
- Append-only event log → per-project and per-task Activity feeds
- Dark "engineering command center" UI: Dashboard, Task Board, Agent Team,
  Workspace browser, Approvals, Activity

Not yet: LLM runtime (M2), agent execution pipeline (M3), Debugger/Evaluator
automation (M4), automatic orchestration (M5).

## Layout

```
apps/
  server/    @shos/server — Fastify REST API (port 3210), node:sqlite
                            persistence, domain services, workspace boundary
  web/       @shos/web    — React SPA command center (Vite, port 5173)
packages/
  shared/    @shos/shared — types + pure task status machine, consumed by
                            both server and web
data/
  shos.db                 — SQLite database (created on first run)
  workspaces/<projectId>/ — per-project shared workspace files
docs/                     — audit, architecture, milestones, decisions
```

## Run

```bash
npm install
npm run dev:server   # API on http://127.0.0.1:3210
npm run dev:web      # UI on http://localhost:5173 (proxies /api)
```

## Verify

```bash
npm test           # shared status-machine tests + server API tests
npm run typecheck  # tsc across all packages
npm run build      # production build of the web app
```

## Design docs

- `docs/audit.md` — Phase A repository audit (Academy pattern mapping)
- `docs/architecture.md` — domain model, state machine, security boundaries
- `docs/milestones.md` — M1–M6 plan with definitions of done
- `docs/decisions.md` — decisions awaiting Human Lead sign-off

## Principles enforced in code

- Never fake a result: task completion is gated behind a human approval,
  artifacts are real files, and there is no LLM call until a real provider
  is configured (Demo Mode arrives with the M2 runtime).
- Every mutation appends to the event log — the audit trail is not optional.
- All workspace I/O goes through `WorkspaceManager`; every path resolves
  inside `data/workspaces/<projectId>/` and escapes are rejected.
