# Solo Hackathon OS

An AI-powered operating team for a solo product builder competing in **The
Dreamer** track. You are the **Human Lead** — an Orchestrator plus specialized
agents (Product Strategist, Innovation Researcher, Solution Architect, MVP
Builder, Critic / Jury Reviewer, Debugger) produce **verifiable artifacts** in
a shared workspace under human control.

## Status: Milestone 8 in progress — Provider Preflight ✅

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
- **`POST /api/runtime/provider/check`** — provider preflight: one fixed,
  minimal request → `ok` + latency. Demo Mode is reported as *not tested*
  (never a success), upstream error bodies are masked server-side, and
  credentials are never returned. Agent Team → "Test provider connection"
- Artifact registry: real workspace files + `artifact_versions` history
- Append-only event log → per-project and per-task Activity feeds
- Dark "engineering command center" UI: Dashboard, Task Board, Agent Team,
  Workspace browser, Evidence, Approvals, Activity

Not yet: the rest of production hardening (observability, rate limits,
code-editing integration).

## How it works

### System layers

```mermaid
flowchart TB
    UI["React SPA :5173<br/>Dashboard · Task Board · Evidence · Approvals"]
    API["Fastify REST :3210"]
    UI -->|HTTP + JSON| API
    subgraph Server["apps/server"]
        R["routes/<br/>request schema validation"]
        D["domain/<br/>tasks · approvals · artifacts · evidence<br/>readiness · progress · runs · events"]
        RT["runtime/<br/>engine loop · tool registry · prompts · context"]
        WS["workspace/<br/>path-escape + symlink boundary"]
        DB[("node:sqlite<br/>migrations v1–v5")]
        FS[/"data/workspaces/&lt;projectId&gt;/<br/>real files"/]
        LLM["LLMProvider<br/>DemoProvider (labelled) or OpenAI-compatible"]
        R --> D
        RT --> WS
        D --> RT
        D --> WS
        D --> DB
        WS --> FS
        RT --> LLM
    end
    API --> R
```

Agents never touch the filesystem or the DB directly — every effect goes
through a typed tool call that `agent.capabilities` must allow.

### The approval gate — nothing marks itself done

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> in_progress: deps completed + agent run starts
    in_progress --> review: run produced ≥1 artifact
    in_progress --> failed: error / timeout (max 3 retries)
    in_progress --> blocked
    review --> completed: Approval "approved"
    review --> in_progress: rejected / changes_requested
    failed --> pending: retry
    blocked --> pending
    note right of review
      review → completed is REJECTED
      unless it comes through
      ApprovalManager.decide() —
      there is no other path.
    end note
```

### The Dreamer workflow — one click, five gated stages

```mermaid
flowchart LR
    subgraph kickoff["Start Dreamer workflow"]
        A["Stage A<br/>Problem brief<br/><i>research/problem-brief.md</i>"]
        B["Stage B<br/>Solution concept<br/><i>innovation/solution-concept.md</i>"]
        C["Stage C<br/>Architecture<br/><i>architecture/solution-architecture.md</i>"]
        D["Stage D<br/>MVP plan<br/><i>implementation/mvp-build-plan.md</i>"]
        E["Stage E<br/>Jury review<br/><i>testing/jury-review.md</i>"]
        A --> B --> C --> D --> E
    end
```

Every stage depends on **all** its ancestors, so each downstream agent's
run context inlines every upstream deliverable — the Critic reviews all
four. Between stages sits the approval gate: `run-next` returns
`NO_READY_TASK` until the current `review` is decided.

### Orchestrator-proposed plans — the agent plans, you decide

```mermaid
flowchart TD
    X["POST /decompose {goal}"] --> L["Orchestrator proposes<br/>JSON task graph"]
    L --> V{"runtime/plan.ts<br/>validates"}
    V -->|"unknown agent · forward dep ·<br/>no criteria · >10 tasks"| BAD["BAD_PLAN 400<br/>zero side effects"]
    V -->|valid| P["plan_proposal approval<br/>status: pending"]
    P --> H{"Human Lead decides"}
    H -->|approved| M["tasks materialize<br/>dep indices → real task IDs<br/><i>plan.executed</i> event"]
    H -->|"rejected / changes_requested"| N["nothing created"]
    H -->|decide later| P
```

A pending proposal for the same goal is idempotent — re-decomposing
returns the existing approval instead of queueing a duplicate.

### Reports and readiness — computed, never asserted

```mermaid
flowchart LR
    DB[("live state:<br/>tasks · approvals<br/>artifacts · runs · evidence")]
    PR["progress-report<br/>→ reports/progress-report.md"]
    RR["readiness-report<br/>rubric → ready / needs_work / not_ready<br/>→ submission/*.md"]
    DB --> PR
    DB --> RR
    PR -.->|"unverified evidence listed<br/>under honesty notes"| H["Human Lead"]
    RR -.->|"fallback plan names every<br/>unverified demo_assertion"| H
```

Both reports are deterministic functions over the DB — every figure traces
to a real record. They version artifacts instead of overwriting.

## Using it — the typical session

1. **New Project** (sidebar) — give it a goal. Workspace skeleton +
   starter templates are seeded on disk.
2. **Task Board → ✦ Start Dreamer workflow** — five stages queued with
   cumulative dependencies.
3. **▶ Run next**, then **Approvals → Approve** — repeat per stage. The
   run writes the stage's artifact; your approval completes it and
   unblocks the next stage.
4. **◈ Propose plan** for anything outside the five stages — the
   Orchestrator's graph lands in Approvals; approve to materialize it.
5. **Evidence** — record each pitch claim with its source; verify (source
   required) or refute as you learn. Agents log claims as `unverified`.
6. **⟳ Progress report** anytime — who's blocked, what's unverified.
7. **✓ Readiness** before submitting — rubric verdict + demo checklist
   with a fallback plan.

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
