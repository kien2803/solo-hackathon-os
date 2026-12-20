# Solo Hackathon OS

An AI-powered operating team for a solo product builder competing in **The
Dreamer** track. You are the **Human Lead** — an Orchestrator plus specialized
agents (Product Strategist, Innovation Researcher, Solution Architect, MVP
Builder, Critic / Jury Reviewer, Debugger) produce **verifiable artifacts** in
a shared workspace under human control.

## Status: Milestone 5 — Dreamer Workflow Foundation ✅

Working today:

- Projects with a goal + seeded shared workspace on disk
  (`data/workspaces/<projectId>/`) — Dreamer layout with starter templates
- Task management with an **enforced state machine**
  (`pending → in_progress → review → completed`, plus `blocked`, `failed`,
  `needs_approval`, `cancelled`), dependency gating, and cycle detection
- **Evidence-checked completion** — entering `review` always opens a
  `task_review` approval; the only path to `completed` is a human decision in
  the Approval Center (`approved` / `rejected` / `changes_requested`)
- Seven-agent Dreamer roster with per-agent capability allowlists (the tool
  permissions the executor enforces); stable IDs + migration for existing DBs
- **Bounded agent runtime** — per-task LLM runs produce real artifacts with
  full traces; Demo Mode labels its output; failures flip tasks to `failed`
  with bounded retry, escalation to the Debugger, and evaluation passes
- **`POST /api/projects/:id/dreamer-kickoff`** — creates the five-stage
  workflow (problem brief → solution concept → architecture → MVP plan →
  jury review), idempotent on repeat calls
- **`POST /api/projects/:id/run-next`** — runs the next task whose
  dependencies are all approved; `NO_READY_TASK` while the gate blocks
- **`POST /api/projects/:id/decompose`** — the Orchestrator proposes a task
  graph for a goal; the LLM output is validated (agent IDs, dependency
  indices, acceptance criteria, acyclicity, bounds) and parked as a
  `plan_proposal` approval — tasks materialize only on human approval
- **`POST /api/projects/:id/progress-report`** — deterministic report built
  from live tasks/approvals/artifacts/runs/evidence, versioned at
  `reports/progress-report.md`; blocked work and unknowns are labelled
- **Evidence register** — every pitch claim is a first-class record
  (`claim | observation | benchmark | demo_assertion`); agents record via
  `evidence.record` but only a human can mark `verified`, and only with a
  source. Refuted entries stay as audit trail.
- **`POST /api/projects/:id/readiness-report`** — rubric-based verdict
  (`ready | needs_work | not_ready`) over the mandated deliverables,
  evidence coverage and open decisions; versions
  `submission/readiness-report.md` + `submission/demo-checklist.md` with a
  fallback plan naming every unverified demo assertion
- Artifact registry: real workspace files + `artifact_versions` history
- Append-only event log → per-project and per-task Activity feeds
- Dark "engineering command center" UI: Dashboard, Task Board, Agent Team,
  Workspace browser, Evidence, Approvals, Activity

Not yet: production hardening (M8).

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

- `docs/DREAMER_UPGRADE_PLAN.md` — Dreamer operating-team spec (roster,
  stages, invariants)
- `docs/audit.md` — Phase A repository audit (Academy pattern mapping)
- `docs/architecture.md` — domain model, state machine, security boundaries
- `docs/milestones.md` — M1–M8 plan with definitions of done
- `docs/decisions.md` — decisions awaiting Human Lead sign-off

## Principles enforced in code

- Never fake a result: task completion is gated behind a human approval,
  artifacts are real files, and Demo Mode output is always labelled
  synthetic.
- Every mutation appends to the event log — the audit trail is not optional.
- All workspace I/O goes through `WorkspaceManager`; every path resolves
  inside `data/workspaces/<projectId>/` and escapes are rejected.
- Agents have no shell, eval, or exec tool — only an allowlist of typed
  tools gated by `agent.capabilities`.
