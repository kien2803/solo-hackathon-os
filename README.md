# Solo Hackathon OS

A founder-centric **AI workforce workspace**. You are the Founder — an
Orchestrator (Chief of Staff) plus six specialized agents (Product
Strategist, Innovation Researcher, Solution Architect, MVP Builder,
Critic / Jury Reviewer, Debugger) produce **verifiable artifacts** in a
shared workspace under your control. Built originally for **The Dreamer**
hackathon track; now a general operating system for a one-person AI team.
("Base" is the hackathon team name, not the product.)

## Status: Blueprint V1 complete (see `docs/BLUEPRINT_V1.md`)

Real-backend execution is verified end-to-end: a full Dreamer chain
(brief → concept → architecture → build plan → jury review) ran through
live Devin API sessions — real branches and PRs on a registered repo —
with every stage stopping at the human approval gate. See `STATUS.md`
for the latest run log and `scripts/drive-chain.mjs` for the driver.

## Quick start (Windows 10/11)

1. Install **Node.js 22.5+** (LTS) from nodejs.org — the only prerequisite.
2. Double-click **`Start-Solo-Hackathon-OS.bat`**.
3. First launch only: dependencies install and the UI builds automatically
   (a few minutes — later launches reuse them).
4. The app opens in your browser at `http://127.0.0.1:3210` inside a
   ready-made **My Workspace** project — Demo Mode, no setup required.
5. When you're ready: **Settings** → paste your AI provider keys and Devin
   credentials — they take effect immediately, no restart.
6. **`Stop-Solo-Hackathon-OS.bat`** (or closing the launcher window)
   shuts everything down cleanly; `Create-Desktop-Shortcut.bat` pins a
   desktop icon. Launching twice never starts a duplicate server.

See `docs/QUICKSTART.md` for the founder walkthrough and
`docs/SETUP.md` for the full bilingual (EN/VI) engine configuration
guide — LLM provider, Devin, Orca, Brave, `.env` reference, and
troubleshooting. Developers can keep using the terminal commands
below — the launcher is additive.

## Features

### AI workforce
- **Seven-agent roster** — Orchestrator + six specialists, each with
  identity, capabilities, and a **versioned skill pack**
  (`skills/agents/<id>/{manifest.json, instructions.md}` + three shared
  packs). Skill content is repo-versioned; the DB tracks assignments,
  versions and checksums.
- **Skills ≠ permissions** — a skill may *suggest* tools, but the
  effective tool set is `suggestedTools ∩ agent.capabilities`. Uncovered
  requirements surface as warnings, never silent grants.
- **Direct agent chat** — persistent per-agent conversations with
  per-turn provenance (skills used, provider, token usage). A
  conversation converts to a real task in one click.
- **Team collaboration** — `handoff.create` lets any agent transfer work
  with objective/findings/artifacts/acceptance-criteria; the Founder
  decides acceptance, and accepting can spawn the receiver's task with
  full context. Team Chat mixes founder posts, handoff notices and the
  **read-only Team Reporter** (five-section plain-language reports,
  Vietnamese by default, on-demand only).

### Guided workflow
- **Dreamer kickoff** — one click creates five gated stages: problem
  brief → solution concept → architecture → MVP plan → jury review.
  Each stage depends on *all* ancestors. Idempotent.
- **Run next task** — executes one ready task; `NO_READY_TASK` while the
  approval gate blocks. Shared `findReadyTask` rule between UI + server.
- **Orchestrator plans** — `POST /api/projects/:id/decompose` asks the
  Orchestrator for a task graph; validated output is parked as a
  `plan_proposal` approval — tasks materialize only on approval.

### Execution — real coding agents
- **`execution.delegate` tool** (builder capability) hands a task to an
  external coding backend via a server-side bridge — agents never get a
  shell. The collected result lands as a labelled artifact + `unverified`
  evidence; the task still waits at `review` for your decision.
- **Repository registry** — sessions may only target repositories the
  Founder registered per project (`POST /api/projects/:id/repositories`);
  `delegate()` takes a `repoId`, never a raw path — a session can't run
  against the wrong repo.
- **Execution routing** — per-call backend → `projects.exec_backend` →
  global default; the session always continues on its stamped backend.
- **Run engine selection** (`POST /api/tasks/:id/run {engine}`) — `llm`
  is the in-process reasoning loop for light work; a backend name
  (`devin`, `orca`) drives a real external session end-to-end
  (delegate → poll → collect → review gate). Only real backends
  auto-promote to the default; `demo` keeps the honestly-labelled
  LLM loop. Failures never fall back to demo — the run is marked
  `failed` with the engine it actually used.
- **Per-agent Devin sessions** — backend runs carry the agent's own
  identity, skill instructions, task and context into the session
  prompt; sessions are tagged `agent:`/`project:`/`task:`/`repo:` and
  bound to the project's registered `git_remote` repo (`repos` field,
  verified against Devin API v3). Runs linked to live sessions resume
  automatically after a server restart.
- **Three backends** (`SHOS_EXEC_BACKEND`):
  - `orca` — local workers via the verified Orca CLI contract
    (run → task → worker, confirmed vs abandoned stops).
  - `devin` — billed Devin API **v3** sessions, budget-guarded, ACU
    consumption recorded.
  - `demo` — clearly labelled simulated output (default).
  **Every non-demo backend** requires an explicit Founder confirmation
  per session — enforced in `delegate()`, not just the UI.
- **Build & verify** — allowlisted verify commands (`SHOS_VERIFY_CMDS`)
  run inside the session worktree; outcome + diff captured on the session.

### Usage & budget
- **Append-only usage ledger** — every LLM call (runs, chat, reports) and
  every execution session is recorded with `actual / estimated /
  unavailable` metric sources. Demo-provider figures are `estimated` —
  never presented as real consumption.
- **Budget guard** — per-agent / per-task / per-project token and cost
  caps plus a max-concurrent-Devin-sessions policy. Breaches return 429
  `BUDGET_EXCEEDED`. Only *actual* metrics count.
- **Per-agent ACU allocation** — Devin account quota is shared; Solo
  Hackathon OS slices it into internal per-agent budgets
  (`scope:'agent'`, `metric:'acus'`). Three tiers — global, project,
  agent — are checked before every session and clamp its
  `max_acu_limit`; ACU is reserved before dispatch and reconciled to
  provider-confirmed actuals on settle. `GET /api/usage/agents` reports
  allocated/used/reserved/remaining per agent; `GET /api/usage/devin`
  shows account-vs-internal honestly (the API exposes no account quota
  — we never fabricate one).
- **Usage page** — summary cards, policy CRUD, per-record source labels,
  the Devin account-vs-internal panel and the per-agent ACU table.

### Professional workspace
- **Studio** (`/studio`) — three panels: sessions + tasks navigation, a
  detail workbench (instructions, worker output, diff viewer, verify
  runner, Devin messaging), and an agent inspector (skills, effective
  tools, current work, pending approvals).
- **Command Center** (`/command`) — next-action card, live runs +
  sessions, pending decisions, agent status.
- **My Decisions** — approval center; **Files** — real workspace browser;
  **Evidence / Activity** — claim register and audit trail.

### Human control — the approval gate
- Entering `review` always opens a `task_review` approval; the **only**
  path to `completed` is a human decision. The state machine rejects
  `review → completed` from anywhere else.
- Agents have no shell/eval/exec — only typed tools gated by
  `agent.capabilities` (`workspace.*`, `artifact.write`, `evidence.record`,
  `research.*`, `execution.delegate`, `handoff.create`).
- Bounded runs: max 10 iterations, 120 s timeout; a run only moves a
  task to `review` if it actually produced ≥1 artifact.
- Real (non-demo) execution needs a visible confirmation — enforced in
  `delegate()`, not just the UI.
- `research.fetch` is SSRF-guarded: DNS-resolved targets must be public,
  every redirect hop is re-validated, internal/cloud-metadata addresses
  are refused.

### Evidence & reports
- **Evidence register** — claims are first-class records
  (`claim | observation | benchmark | demo_assertion`). Agent-recorded
  entries land `unverified`; only a human can verify (source required).
- **Progress / readiness reports** — deterministic functions over live
  state, versioned as artifacts; unknowns are labelled, never asserted.
- **Append-only event log** — every mutation audited; runs write full
  JSON traces to `logs/agent-traces/`.

### Provider
- Any OpenAI-compatible endpoint (`SHOS_LLM_*`) — unset → **Demo Mode**,
  always labelled synthetic.
- **Preflight** — `POST /api/runtime/provider/check` → `ok` + latency;
  Demo Mode reports *not tested*; upstream errors masked server-side.

## How it works

```mermaid
flowchart TB
    UI["React SPA :5173<br/>Overview · Command · Team Chat · Tasks<br/>AI Team · Studio · Files · Evidence<br/>Usage · Activity · My Decisions"]
    API["Fastify REST :3210"]
    UI -->|HTTP + JSON| API
    subgraph Server["apps/server"]
        R["routes/<br/>projects · tasks · agents · artifacts<br/>approvals · evidence · workflow · runs<br/>executions · skills · conversations<br/>team · usage"]
        D["domain/<br/>tasks · approvals · artifacts · evidence<br/>executions · runs · events"]
        SK["skills/ + conversations/ + team/ + usage/<br/>registry · resolver · service<br/>board · handoffs · reporter · ledger · guard"]
        RT["runtime/<br/>engine loop · tools · providers<br/>exec bridges: orca · devin · demo"]
        DB[("node:sqlite<br/>migrations v1–v16")]
        LLM["LLMProvider<br/>Demo or OpenAI-compatible"]
        R --> D
        D --> SK
        D --> RT
        SK --> DB
        D --> DB
        RT --> LLM
    end
    EX["External execution<br/>Orca CLI workers · Devin API v3"]
    RT -.->|server-side bridge only| EX
    SH["packages/shared<br/>types · status machine · next-action rules"]
    Server -.contract.-> SH
    UI -.same rules.-> SH
    API --> R
```

### The approval gate — nothing marks itself done

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> in_progress: deps completed + agent run starts
    in_progress --> review: run produced ≥1 artifact
    in_progress --> failed: error / timeout (max 3 retries)
    review --> completed: Approval "approved"
    review --> in_progress: rejected / changes_requested
    failed --> pending: retry
    blocked --> pending
    note right of review
      review → completed is REJECTED
      unless via ApprovalManager.decide()
    end note
```

### Execution delegation — same pipeline, three backends

```mermaid
flowchart LR
    T["Task (builder)"] --> DG["execution.delegate<br/>or Delegate button"]
    DG --> CF{"billed backend?"}
    CF -->|devin| CONF["Founder confirmation<br/>+ budget guard"]
    CF -->|orca / demo| B["ExecutionBridge.dispatch"]
    CONF --> B
    B --> SES["execution_session<br/>dispatched → running →<br/>awaiting_collection"]
    SES --> COL["collect → labelled artifact<br/>+ unverified evidence"]
    COL --> REV["review → Founder decides"]
    SES -.->|cancel| STOP["stop confirmed / abandoned<br/>recorded honestly; unspent cap stays<br/>held until the remote settles"]
```

## Using it — the typical session

0. **First launch** — the setup guide checks connectivity, provider, and
   creates your project.
1. **+ New project** — name + one-sentence goal; workspace skeleton is
   seeded under `data/workspaces/<projectId>/`.
2. **Overview / Tasks** — *Start Dreamer workflow* or *Run next task*;
   approve each stage in **My Decisions**.
3. **Chat** — open any agent from **AI Team → 💬** or `/chat/:agentId`;
   convert a conversation into a task when it turns into real work.
4. **Team Chat** — watch handoffs and ask the Reporter how things stand.
5. **Studio** — delegate builder tasks, watch the session, collect the
   result, run a verify command, inspect diffs — then decide.
6. **Usage** — set a Devin-session cap or a per-agent token budget
   before letting the team spend.

## Layout

```
apps/
  server/    @shos/server — Fastify REST API (:3210), node:sqlite
    src/routes/           — HTTP surface
    src/domain/           — business rules (no HTTP imports)
    src/runtime/          — engine, tools, providers, exec/ bridges
    src/skills/           — skill registry + resolver
    src/conversations/    — agent chat service + context builder
    src/team/             — board, handoffs, read-only reporter
    src/usage/            — append-only ledger + budget guard
    src/workspace/        — the only filesystem boundary
  web/       @shos/web    — React SPA (:5173)
packages/
  shared/    @shos/shared — types + pure rules consumed by both ends
skills/                   — versioned skill packs (agents/ + shared/)
scripts/                  — ops tools (launcher, real-run driver, debug)
data/
  solo-hackathon.db       — SQLite database (created on first run)
  workspaces/<projectId>/ — per-project shared workspace files
docs/                     — blueprint, architecture, milestones, decisions
```

## Run

```bash
# Founder path — one process, browser included:
Start-Solo-Hackathon-OS.bat        # Windows one-click launcher
node scripts/launch.mjs            # same launcher, any platform
node scripts/launch.mjs --stop     # graceful shutdown

# Ops tools:
node scripts/drive-chain.mjs <projectId>      # approve gates + run-next until done
node scripts/delete-project.mjs <projectId>   # transactional project deletion
npx tsx scripts/devin-inspect.mts <sessionId> # remote session status/messages

# Developer path — separate watch-mode processes:
npm install
npm run dev:server   # API on http://127.0.0.1:3210 (watch)
npm run dev:web      # UI on http://localhost:5173 (proxies /api)
```

In **launcher mode** the API server also serves the built UI, so a single
process covers the whole app. Provider credentials can be entered in the
**Settings** page — stored encrypted (Windows DPAPI / AES-256-GCM
elsewhere) under `data/settings.json`, never returned to the browser.
Environment variables still work and always win over stored settings.

Environment (all `SHOS_*`, see `apps/server/src/config.ts`):
- `SHOS_LLM_BASE_URL / SHOS_LLM_API_KEY / SHOS_LLM_MODEL` — real provider
  (unset → Demo Mode).
- `SHOS_EXEC_BACKEND` — `demo` (default) | `orca` | `devin` | `disabled`.
- `SHOS_EXEC_ORCA_BIN / _AGENT / _REPO` — Orca worker settings.
- `SHOS_EXEC_DEVIN_API_KEY / _ORG_ID / _BASE_URL / _MAX_ACU` — Devin v3.
- `SHOS_EXEC_POLL_TIMEOUT_MS` — session status poll interval (default 15s).
- `SHOS_EXEC_RUN_TIMEOUT_MS` — backend-run session bound (default 30min).
- `SHOS_VERIFY_CMDS` — comma-separated verify allowlist.
- `SHOS_SEARCH_PROVIDER=brave` + `SHOS_SEARCH_API_KEY` — real web research.
- `SHOS_SEARCH_ALLOW_PRIVATE=1` — opt out of the SSRF guard (local corpora).
- `SHOS_SKILLS_DIR` — skill pack location (default `./skills`).

## Verify

```bash
npm test           # 230 tests: shared + server + web
npm run typecheck  # tsc across all packages
npm run build      # production build of the web app
npm run smoke      # live HTTP smoke against a booted server (demo backend)
```

**Real-Devin acceptance run** (spends REAL ACU — manual, opt-in):

```bash
SHOS_EXEC_DEVIN_API_KEY=… SHOS_EXEC_DEVIN_ORG_ID=… \
SHOS_DEVIN_SMOKE_REPO=owner/repo \
SHOS_DEVIN_SMOKE_CONFIRM=I_ACCEPT_ACU_SPEND \
node apps/server/scripts/devin-smoke.mjs
```

## Design docs

- `docs/SETUP.md` — bilingual EN/VI engine setup + troubleshooting guide
- `docs/BLUEPRINT_V1.md` — the V1 product blueprint (all phases done)
- `docs/DREAMER_UPGRADE_PLAN.md` — Dreamer operating-team spec
- `docs/architecture.md` — domain model, state machine, boundaries
- `docs/milestones.md` — milestone plan with definitions of done
- `docs/decisions.md` — decisions awaiting Founder sign-off
- `STATUS.md` — current state + how to resume

## Principles enforced in code

- Never fake a result: completion is approval-gated, artifacts are real
  files, Demo Mode output is always labelled.
- Every mutation appends to the event log — audit trail is not optional.
- Agents have no shell — only capability-gated typed tools; skills can
  suggest but never grant permissions.
- Billing is opt-in twice: credentials live server-side, and a billed
  session needs an explicit confirmation plus passing the budget guard.
- Usage is honest: estimates and unavailable metrics are labelled and
  never presented as actual consumption.
- Reports are computed from real state; every claim traces to evidence
  or is explicitly labelled `unknown`.
