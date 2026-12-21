# Decisions for Human Lead

Made proactively per "choose the simple option and explain assumptions."
Flag anything you want reversed.

| # | Decision | Rationale | Reversible? |
|---|----------|-----------|-------------|
| 1 | New sibling repo `solo-hackathon-os/` | Academy must not be modified | yes |
| 2 | npm workspaces `apps/* + packages/*` | One repo; `shared` holds types + pure logic consumed by server and web | moderate |
| 3 | `node:sqlite` (built-in) for persistence | Zero native deps on Windows; isolated behind `db/database.ts` | yes — migration runner + single access point |
| 4 | Fastify + REST + polling, no websockets in M1 | Simplest thing that works | yes — SSE later |
| 5 | Single-user localhost, no auth | MVP is a personal tool | yes — add at deploy time |
| 6 | English UI | Hackathon/dev audience | trivial |
| 7 | Artifact history in `artifact_versions` table | Queryable history (versions endpoint) vs opaque sidecar files | yes |
| 8 | Every `review` opens a `task_review` approval | Spec: completion must be verified, never self-declared | config change |
| 9 | No LLM code in M1 | Demo Mode lands with the runtime in M2 | by design |
| 10 | Agent `capabilities` array = tool allowlist | M2 Tool Executor enforces per-agent permissions | additive |
| 11 | Workspace under `data/workspaces/` | All mutable state in one gitignored root | config (`SHOS_DATA_DIR`) |
| 12 | Execution capability prioritized over remaining M8 hardening | The workflow is only useful once agents can execute; rate limits/observability deferred to post-M13 | yes — revisit after a real hackathon |
| 13 | Execution handoff via Orca CLI, server-side | Agents never get a shell: `execution.delegate` is a typed call; the server spawns `orca` workers; results return as artifacts + unverified evidence, approval gate unchanged | yes — `SHOS_EXEC_BACKEND` swap |
| 14 | Async agent runs (202 + poll) | Blocking ~120 s requests break under real providers and Orca sessions; poll `GET /api/runs/:id` instead | yes — API shape unchanged |
| 15 | External research behind `ResearchProvider` | Same pattern as LLMProvider: demo labels itself, Brave adapter behind env config; fetch is http/https-only and bounded | yes — config |
| 16 | One Orca Run per execution session | Runs are the durable namespace/inbox; per-session keeps provenance isolated and cheap | yes — bridge detail |
| 17 | `SHOS_EXEC_BACKEND` defaults to `demo` | Real execution is opt-in like a real LLM; a fresh checkout can't accidentally spawn Orca workers or fail loud | yes — env |
| 18 | `cancel` records stop outcome honestly | `worker-stop` confirms termination; `worker-abandon` only fences — blueprint forbids reporting unconfirmed stops as confirmed | yes — event data |
| 19 | Devin v3 lives behind ExecutionBridge, not a parallel subsystem | Same delegate→collect→review pipeline; billed backend adds confirmation + budget checks in the service layer | yes — backend env swap |
| 20 | Demo-provider usage recorded as estimated, never actual | The ledger must never let simulated figures pass as real consumption; budgets only count actuals | yes — record-level flag |
| 21 | Devin billed sessions require `confirmed:true` at the service layer | Blueprint §3.5 — a UI dialog alone is bypassable; the gate lives in delegate() so agent tools cannot start billed sessions either | config-level |
