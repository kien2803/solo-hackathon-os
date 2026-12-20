# Solo Hackathon OS

An AI-powered operating team for a solo product builder competing in **The
Dreamer** track. You are the **Human Lead** — an Orchestrator plus specialized
agents (Product Strategist, Innovation Researcher, Solution Architect, MVP
Builder, Critic / Jury Reviewer, Debugger) produce **verifiable artifacts** in
a shared workspace under human control.

## Status: Milestone 8 in progress — Provider Preflight done

## Features

### Guided workflow
- **Dreamer kickoff** — one click creates five gated stages: problem brief →
  solution concept → architecture → MVP plan → jury review. Each stage
  depends on *all* its ancestors, so the Critic reviews every upstream
  deliverable. Idempotent on repeat calls.
- **Run next task** — executes exactly one task whose dependencies are all
  approved; `NO_READY_TASK` while the approval gate blocks. The same shared
  `findReadyTask` rule drives the Overview's next-step card — the UI can
  never offer a task the server would refuse.
- **Orchestrator plans** — `POST /api/projects/:id/decompose` asks the
  Orchestrator for a task graph; the LLM output is validated (agent IDs,
  backward-only dependency indices, acceptance criteria, ≤10 tasks) and
  parked as a `plan_proposal` approval — tasks materialize only on human
  approval.
- **Task management** — enforced state machine (`pending → in_progress →
  review → completed`, plus `blocked`, `failed`, `needs_approval`,
  `cancelled`), dependency gating, cycle detection.
- **Quality loop** — bounded retries on failure, one-click escalation of a
  failed run to the Debugger, evaluation passes on reviewed work.

### Human control — the approval gate
- Entering `review` always opens a `task_review` approval; the **only** path
  to `completed` is a human decision (`approved` / `rejected` /
  `changes_requested`). The state machine rejects `review → completed`
  from anywhere else.
- Agents have no shell, eval, or exec — only four typed tools
  (`workspace.list_files`, `workspace.read_file`, `artifact.write`,
  `evidence.record`) gated by per-agent `capabilities`.
- Bounded runs: max 10 iterations, 120 s timeout; a run only moves a task to
  `review` if it actually wrote ≥1 artifact — talk without output doesn't
  count.

### Evidence & reports
- **Evidence register** — every pitch claim is a first-class record
  (`claim | observation | benchmark | demo_assertion`). Agents record via
  the `evidence.record` tool but entries land `unverified`/`unknown`;
  only a human can mark `verified` (source required). `refuted` entries
  stay as audit trail — nothing is deleted.
- **Progress report** — deterministic report from live tasks/approvals/
  artifacts/runs/evidence, versioned at `reports/progress-report.md`;
  blocked work names its unmet dependencies, unknowns are labelled.
- **Readiness report** — rubric verdict (`ready | needs_work | not_ready`)
  over the five mandated deliverables, evidence coverage, open approvals
  and unfinished tasks; versions `submission/readiness-report.md` +
  `submission/demo-checklist.md` whose fallback plan names every
  unverified demo assertion.
- **Append-only event log** → per-project Activity feed; every mutation is
  audited. Agent runs write full JSON traces to `logs/agent-traces/`.

### Provider
- Works with any OpenAI-compatible endpoint (`SHOS_LLM_BASE_URL`,
  `SHOS_LLM_API_KEY`, `SHOS_LLM_MODEL`) — unset → **Demo Mode**, which
  always labels its output synthetic.
- **Provider preflight** — `POST /api/runtime/provider/check` sends one
  fixed, minimal request → `ok` + latency. Demo Mode reports *not tested*
  (never a success), upstream error bodies are masked server-side,
  credentials never leave the server. Single-flight lock on concurrent
  checks.

### Interface
- **Setup guide (M9)** — first-run checklist with live status: app
  reachable → AI provider (Demo Mode shows the server-side `SHOS_LLM_*`
  variables; real providers get the preflight "Test connection") → first
  project → start the workflow. Dismissible, persisted, and always
  reachable again via sidebar → "Setup guide" or `/setup`.
- **Overview** — one context-aware primary action (decisions → failures →
  start → run → readiness → up-to-date), the five stages in plain language,
  Demo Mode notice.
- **Tasks** — guided-workflow actions primary, advanced actions under
  "More actions", plain-language columns, keyboard-accessible cards.
- **My Decisions** — the approval center (badge shows pending count).
- **AI Team** — roster, capabilities, live status, provider preflight.
- **Files** — real workspace browser + artifact content.
- **Evidence / Activity** — the claim register and the audit trail.
- Responsive layout down to phone width; dark "command center" theme.

## How it works

### System layers

```mermaid
flowchart TB
    UI["React SPA :5173<br/>Overview · Tasks · AI Team · Files<br/>Evidence · Activity · My Decisions"]
    API["Fastify REST :3210"]
    UI -->|HTTP + JSON| API
    subgraph Server["apps/server"]
        R["routes/<br/>projects · tasks · agents · artifacts<br/>approvals · evidence · workflow<br/>provider · runs"]
        D["domain/<br/>tasks · approvals · artifacts · evidence<br/>readiness · progress · runs · events"]
        RT["runtime/<br/>engine loop · tool registry · prompts · context"]
        WS["workspace/<br/>path-escape + symlink boundary"]
        DB[("node:sqlite<br/>migrations v1–v5")]
        FS[/"data/workspaces/&lt;projectId&gt;/<br/>real files"/]
        LLM["LLMProvider<br/>DemoProvider (labelled) or OpenAI-compatible"]
        R --> D
        D --> RT
        RT --> WS
        D --> WS
        D --> DB
        WS --> FS
        RT --> LLM
    end
    SH["packages/shared<br/>types · status machine · findReadyTask · deriveNextAction"]
    Server -.shared contract.-> SH
    UI -.same rules.-> SH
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

### The Overview answers "what now" — one rule, shared with the server

```mermaid
flowchart TD
    S["deriveNextAction(tasks, approvals, artifacts)<br/><i>packages/shared — same logic the UI runs</i>"]
    S --> Q1{"pending approvals?"}
    Q1 -->|yes| A1["Review decisions<br/>→ My Decisions"]
    Q1 -->|no| Q2{"failed tasks?"}
    Q2 -->|yes| A2["Inspect failures<br/>→ Tasks"]
    Q2 -->|no| Q3{"no tasks yet?"}
    Q3 -->|yes| A3["Start Dreamer workflow"]
    Q3 -->|no| Q4{"findReadyTask()?<br/><i>same predicate run-next uses</i>"}
    Q4 -->|yes| A4["Run next task"]
    Q4 -->|no| Q5{"work in progress?"}
    Q5 -->|yes| A5["View task board"]
    Q5 -->|no| Q6{"all done +<br/>no readiness report?"}
    Q6 -->|yes| A6["Check submission readiness"]
    Q6 -->|no| A7["You are up to date"]
```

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

0. **First launch** — the setup guide walks through it: checks the app
   answers, shows whether a real AI provider is configured (Demo Mode is
   labelled, not hidden), creates your project, then points you at the
   Overview. Skip or revisit it anytime from the sidebar.
1. **+ New project** (sidebar) — name + one-sentence goal. The workspace
   skeleton and starter templates are seeded under
   `data/workspaces/<projectId>/`.
2. **Overview** — the card says *"Start Dreamer workflow"*; one click
   creates all five stages. (Same button lives on **Tasks**.)
3. **Run next task → My Decisions → Approve** — repeat per stage. The run
   writes the stage's artifact; your approval completes it and unblocks
   the next stage.
4. **Tasks → More actions → Ask Orchestrator to make a plan** for anything
   outside the five stages — the graph lands in My Decisions; approve to
   materialize it.
5. **Evidence** — record each pitch claim with its source; verify (source
   required) or refute as you learn. Agent-recorded claims stay
   `unverified` until you decide.
6. **More actions → Create progress report** anytime — who's blocked,
   what's unverified, all traced to real records.
7. **Check submission readiness** (Overview card or More actions) before
   submitting — rubric verdict + demo checklist with a fallback plan.
8. **AI Team → Test provider connection** — once you've set `SHOS_LLM_*`,
   confirm the real provider works before the team relies on it.

## Layout

```
apps/
  server/    @shos/server — Fastify REST API (port 3210), node:sqlite
                            persistence, domain services, workspace boundary
    src/routes/           — projects · tasks · agents · artifacts ·
                            approvals · evidence · workflow · provider · runs
    src/domain/           — business rules (no HTTP imports)
    src/runtime/          — engine loop, tools, plan, prompts, providers/
    src/workspace/        — the only filesystem boundary
  web/       @shos/web    — React SPA command center (Vite, port 5173)
packages/
  shared/    @shos/shared — types + pure task status machine + the shared
                            ready-task / next-action rules, consumed by
                            both server and web
data/
  shos.db                 — SQLite database (created on first run)
  workspaces/<projectId>/ — per-project shared workspace files
docs/                     — audit, architecture, milestones, decisions, plans
```

## Run

```bash
npm install
npm run dev:server   # API on http://127.0.0.1:3210
npm run dev:web      # UI on http://localhost:5173 (proxies /api)
```

Real LLM: set `SHOS_LLM_BASE_URL` (e.g. `https://api.openai.com/v1`),
`SHOS_LLM_API_KEY`, `SHOS_LLM_MODEL` before `dev:server`. Unset → Demo Mode.

## Verify

```bash
npm test           # shared + server test suites (76 tests)
npm run typecheck  # tsc across all packages
npm run build      # production build of the web app
```

## Design docs

- `docs/DREAMER_UPGRADE_PLAN.md` — Dreamer operating-team spec (roster,
  stages, invariants)
- `docs/UX_V1_PLAN.md` — interface intent, non-goals, manual QA checklist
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
- Reports are computed from real state; every claim traces to an evidence
  record or is explicitly labelled `unknown`.
