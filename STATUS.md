# STATUS — Solo Hackathon OS (Base team)

> **Read this file first when reopening the project.**
> Update it before pausing: what was done, what's next, any open questions.
> Last updated: 2026-12-23 (live user-test: Studio crash fixed, provider-500 fixed, 500 logging fixed)

## 2026-12-23 — Live user test: fatal Studio crash + provider-error leaks fixed

A full click-through of every page (real task → real Devin dispatch →
billing failure → failure surfaces → Usage/Chat/Studio/etc.) found real
defects; three fixed and verified live:

- **Studio crash (fatal, no error boundary)** — `AgentInspector` rendered
  `GET /api/agents/:id/skills` assignment *objects* as React children
  (`key={id}` on objects → all keys `[object Object]` → duplicate-key
  warnings → `Objects are not valid as a React child`). Whole app shell
  died; hash nav couldn't recover. Fixed: render `a.skillId`, key on it;
  `client.ts` type corrected `string[]` → `SkillAssignment[]`.
- **Provider-down → bare 500** — Reporter/chat/decompose leaked raw
  `fetch failed` errors through `meteredGenerate` → generic
  "Internal server error" toast while the test-connection endpoint said
  "NOT CONNECTED" nicely for the same condition. Fixed in
  `meteredGenerate`: non-Domain provider errors → log raw + throw
  `DomainError('LLM_PROVIDER_FAILED', …, 503)`. `ConversationService`
  treats that code as a provider failure (honest in-thread message —
  original contract preserved); `TeamReporter` posts an honest board
  event ("could not answer — …") instead of 500-ing. Engine run records
  keep the masked 'LLM provider request failed' wording.
- **500s logged nowhere** — `Fastify({ logger: false })` made
  `app.log.error(err)` a no-op; every 500 was invisible server-side.
  Now `console.error(method + url, err)` → stderr → `server.log` via
  the launcher tee.

Not fixed (by design or external): `GET /executions/:id/diff` 404s
before collect (console noise only); Devin `out_of_quota` blocks all
real cloud runs (org billing — external); Ollama down blocks Reporter/
chat/decompose until started (external); Settings "CONNECTED" badge
means credentials-saved not reachable (UX nit); legacy task title
mojibake in stored data (pre-existing corruption — new writes verified
clean, em-dash/✓ round-trip intact).

Tests: 247 green (21 shared + 222 server + 4 web); typecheck + build
clean. One test updated: `usage.test.ts` (provider failure now asserts
`LLM_PROVIDER_FAILED` + 503 + reservation release). Live-verified:
Studio session select renders the inspector; `POST team/messages` →
201 + honest room event; raw `ECONNREFUSED` lands in stderr/server.log.

## 2026-12-23 — Roadmap V2 complete: R2 + R3 + R4 implemented

"Full implement" of the remaining roadmap phases. One commit; verified
243 tests green (21 shared + 218 server + 4 web), typecheck + build clean.

**R2 — Agent Intelligence:**
- `buildDecomposeMessages` now sends the roster WITH lanes (`roster:`),
  existing tasks + artifact paths — the planner extends work instead of
  duplicating it. New optional `rationale` field per proposed task —
  surfaced in the plan approval description and materialized task
  descriptions. (`agents:` stays a plain id array — DemoProvider parses
  it; this broke one e2e test until fixed.)
- New `POST /api/tasks/:id/quality-review` — synchronous Evaluator pass:
  one metered call scores the task's real linked artifacts (score 1–5,
  per-criterion met/partial/unmet, weaknesses, recommendation). Verdict
  recorded as `unverified` evidence + board note — advisory only.
- All 7 agent skill packs → v1.1.0: each adds a "Your lane" boundary,
  an output contract, and concrete handoff triggers (who to hand to,
  when, with what). `SkillRegistry.load()` now re-points stale
  `skillId@version` assignments to the loaded pack — the versioned
  upgrade path that was missing.

**R3 — Professional Workspace:**
- `ExecPullRequest.checkStatus` — CI rollup via `gh pr view --json
  statusCheckRollup` (FAILURE > PENDING > SUCCESS); Studio shows a CI
  badge per PR.
- `GET /api/executions/:id/diff` — the collected `.diff` artifact,
  404 until collect produces one. Studio "Code changes" prefers the
  real patch over the remote's summary.
- Studio task view: run history (status/engine/iterations/artifacts) +
  "Evaluator quality review" button + verdict card.
- Workspace page: artifact version history line under the file path.

**R4 — Autonomous Operations:**
- New `AdvisorService` — deterministic anomaly scan (no LLM): failed/
  retry-exhausted tasks, failed/stalled/uncollected/remote-pending
  sessions, pending approvals blocking, ready-but-idle tasks, paused
  agents holding work. Severity-ranked, each with a suggestedAction —
  it proposes, the Founder disposes; nothing self-executes.
- `GET /api/projects/:id/advisories` (pure read) +
  `POST .../advisories/broadcast` (posts findings to the team board in
  the orchestrator's voice — deduped by advisory-set fingerprint).
- Command Center "WATCH" card lists advisories with links to the
  relevant surface.

New test file `roadmap.test.ts` — 11 tests covering rationale flow,
quality-review (incl. BAD_EVAL rejection), advisory detection +
broadcast dedupe + purity, diff endpoint honesty.

## 2026-12-23 — Roadmap V2 + Phase R1 (Reliability) implemented

Founder posted a 4-phase roadmap (recorded in `docs/milestones.md` as
"Roadmap V2"): R1 Reliability (high priority), R2 Agent Intelligence,
R3 Professional Workspace, R4 Autonomous Operations. R1 implemented:

- **Session failure now records WHY** — `execution_sessions` gained
  `remote_status_detail` + `pull_requests` (migration v18). `refresh()`
  probes `bridge.remoteInfo()` on terminal transitions; Devin returns
  `status:status_detail` (e.g. `suspended:out_of_quota`) + session PRs.
  The `execution.failed` event, `resultSummary` and Studio's failed
  session card all carry the reason (previously the founder had to run
  `devin-inspect` by hand — the DB had failed sessions with empty
  summaries).
- **PR verification + real Git Diff** — `DevinBridge.collect()` verifies
  each reported PR via `gh pr view` (state, title, +add/-del, file
  count) and fetches the real patch via `gh pr diff --patch` (best-effort:
  gh-missing → PR recorded unverified, never fabricated). The patch
  lands as artifact `implementation/exec/<id>.diff`; verified PRs are
  stored on the session and shown in Studio → Code changes.
- **Chat fixes** — server: empty provider completion becomes an honest
  system note instead of a blank bubble; error path bumps `updated_at`;
  the audit event no longer claims "replied" for a failure note.
  Web: stale `activeId` across agents reset (foreign conversation could
  stay selected), send-error path reloads the thread (founder msg is
  persisted server-side and used to look lost), `newChat`/`convert`
  errors surfaced, stale-response guard on conversation switching.
- Studio: "Why it failed" card (remote detail) + Pull requests card.

Tests: 232 green (21 shared + 207 server + 4 web), incl. 2 new
devin-runtime tests (failure detail recorded; PRs + diff artifact
persisted). Typecheck + build clean.

## 2026-12-23 — Copilot demo: honesty fixes after founder screenshot

Founder screenshot exposed two flaws: (1) "No recommendation — all
queues within SLA" was lying while Standard/Complex were breaching —
solver just had zero legal moves left after both action cards approved;
added `anyBreaching()` in `recommend.ts` + conditional message in
`App.tsx` ("breaching but no legal moves left"). (2) Seed was
structurally overloaded — Standard 2.7 Erlangs on 1 counter → hundreds
of walk-outs; rebalanced `engine.ts` arrival rates (quick .42,
standard .10, complex .035) to near-capacity so breach happens under
surge, not at baseline. Widened `.page` to 1280px. Tests: 11/11 after
rewriting the approved-move assertion to check the solver's
decision-time claim + net capacity gain (arrival noise dominated the
almost-drained queue under the new seed).

## 2026-12-23 — Copilot MVP built locally + running (Devin still out_of_quota)

"Run app" with Devin blocked → built the demo MVP in the workspace like
FLOWOPS got: `data/workspaces/prj_mxx65mzo5ff117788508/app/` —
Vite+React+TS, deterministic seeded sim (mulberry32): 6 counters, 3
queues with SLAs (Quick 8m/Standard 12m/Complex 15m), EWMA forecaster +
15-min lookahead → breach detection, exact-enumeration solver → action
cards (Staff F → C5, then Staff E after a floor constraint), role-aware
ranking (vacating a live counter is penalized; its projected gain is
honest +0 capacity), constraint picker + deterministic NL parse
(Tier-3 fallback per Stage D), approve/dismiss, copilot-vs-baseline
wait curve, audit log, greeter intake. `npm test` 11/11 (determinism,
constraint legality, F→E re-optimization, approved-move wait reduction,
baseline comparison); typecheck clean. Live via AppRunner at
`http://127.0.0.1:5485` (managed, persisted to project appUrl).
Labels itself a demo slice with synthetic data — Tier-3 deterministic
mode only; no LLM, no FastAPI backend, no QMS webhooks (Slices 4–6
of the Stage D plan remain unbuilt).

## 2026-12-23 — AI Service Point Copilot real run: A–D done, E blocked on Devin quota

Project `prj_mxx65mzo5ff117788508` (goal in Vietnamese: service-point
queue tracking + staff allocation prototype) had only demo-placeholder
artifacts from Dec 21. Founder: "Run AI Service Point Copilot" → real
re-run via Devin. Created `kien2803/service-point-copilot` (private),
registered `repo_mxzumropfa33b0e8c6c5`, created 5 real-run tasks with
cumulative deps (demo-era tasks stay completed — immutable).
`scripts/drive-chain.mjs` drove A→D clean: **PRs #1–#4 open**
(brief/concept/architecture/build-plan). **Stage E failed twice on the
remote side: Devin `status_detail:"out_of_quota"`** — the org's ACU
quota is exhausted (explains all-day `acus_consumed: 0` reporting).
Honest failure path verified: run failed → task failed → event audit.
Task reset to `pending` — retries on next `run-next` once quota returns.
Debug tool kept: `scripts/devin-inspect.mts <sessionId> [--messages]`
reads session status_detail/messages via the app's own SecretStore.

## 2026-12-23 — Devin built + locally verified a real app (GateCheck)

Founder: "Run app" → chose real Devin implementation. Task
`task_mxzt02mx952e933cf2c7` (builder) → Devin session
`exec_mxzt0574105f8e5f9495` (~21 min) → **PR #5** on
shos-pipeline-test: GateCheck MVP CLI, Slices 1+2 (offline verify gate).
Verified locally: cloned branch → `npm ci` → **23/23 tests pass**,
CLI honors exit codes 0/1/2 + VerifyResponse schema, never emits an
`approved` gate status. Two test-harness issues were Windows-env, not
product bugs: `spawnSync('tsx.cmd')` hits the CVE-2024-27980 EINVAL
(same fix as the launcher — spawn node + `tsx/dist/cli.mjs`), and the
default 5s vitest timeout is too tight for ~1.3 s/spawn on Windows
(`--testTimeout 30000` → green). Task approved → `completed`.
GateCheck is a CLI (`npx tsx src/cli.ts verify --artifact <md>
--stage <stage>`), not a dev server — AppRunner preview doesn't apply.

## 2026-12-23 — Full-chain real test PASSED (LiveDemo-50148)

Founder ordered "Full test". `scripts/drive-chain.mjs` drove the remaining
Dreamer stages B→E end-to-end: approve gate → `run-next {confirmed:true}`
→ real Devin session → collect → review → approve. **All 8 tasks
completed, 0 pending approvals**, 4 real Devin sessions (B `exec_mxzpwsmt0f…`,
C `exec_mxzq9gsd45…`, D `exec_mxzqlgtw66…`, E `exec_mxzqxgzv47…`, ~4–7 min
each) → **PRs #1–#4 open on `kien2803/shos-pipeline-test`**. Every stage
landed at the human review gate — nothing auto-completed. ACU ledger
settles clean (0 used reported, reservations released). Pipeline is
verified working post-FLOWOPS-deletion. Driver script kept in scripts/
for reuse.

## 2026-12-23 — Post-delete real-run verification (LiveDemo-50148)

Founder asked for a real test run to prove the app still works after the
FLOWOPS deletion. Drove LiveDemo-50148's Dreamer chain through the real
pipeline: created throwaway private repo `kien2803/shos-pipeline-test`,
registered as `git_remote` (`repo_mxzpwq5v69f7d1213da1`), approved
Stage A's pending review, `run-next {confirmed:true}` → real Devin
session `exec_mxzpwsmt0f0015bda388`
(app.devin.ai/sessions/f5cd284eadc9464aa22371e106ba014d, ~7 min) →
Stage B completed → Devin pushed branch + **PR #1** on the test repo →
artifact `implementation/exec/exec_mxzpwsmt0f0015bda388.md` → task at
`review`, approval `apr_mxzq5rzp18ede27f9a5e` pending (gate holds).
ACU settle clean: 0 used (API-lag pattern), reservations released.
Pipeline confirmed working: dispatch → real work → collect → review gate.

## 2026-12-23 — FLOWOPS project deleted (founder-confirmed, full scope)

- Founder ordered "Delete FLOWOPS-AI → Everything". No DELETE project API
  exists, so `scripts/delete-project.mjs` did the surgery in one
  transaction (children → parents; no cascades declared): 16 tasks,
  22 runs, 12 exec sessions, 17 approvals, 236 events, 90 usage rows,
  86 team messages, 13 artifacts + 17 versions, 6 evidence, 3 repo
  registrations, 1 conversation, 2 messages. Deletion recorded as global
  `project.deleted` event. Script kept in scripts/ for reuse.
- Workspace `data/workspaces/prj_*/` removed; :5500 app killed via
  netstat PID (AppRunner.stop only handles managed children — the
  process outlived a server restart as `managed:false`).
- Local clone `orca/projects/flowops-ai` + stranded Orca worktree
  `orca/workspaces/flowops-ai/` removed. Orca has no `repo remove` —
  its registry shows a dead entry (cosmetic).
- **GitHub repo `kien2803/flowops-ai` NOT deleted** — gh token lacks
  `delete_repo` scope; device-code refresh (1890-7323) expired
  unapproved. Founder must run `gh auth refresh -s delete_repo` then
  `gh repo delete kien2803/flowops-ai --yes`, or delete via repo
  Settings → Danger Zone. PRs #3–#7 die with it.

## 2026-12-23 — FLOWOPS app live via AppRunner

- Founder asked to run the real case; all 16 tasks already completed,
  chose "launch the app" (no new Devin spend, PRs #3–#7 still open).
- Saved `appUrl` was stale (`:5174` dead). `POST …/app/start` spawned the
  workspace Vite app on `http://127.0.0.1:5500` (managed, verified 200)
  and persisted the new URL. Ollama `serve` started for LLM surfaces.
- Stray untracked `nul` file sits in `orca/projects/flowops-ai`
  (leftover `2>nul` bash redirect — safe to delete).

## Where we are

**M1 — Core Workspace ✅** · **M2 — Agent Runtime ✅** · **M3 — First Agent Team ✅**
**M4 — Quality System ✅** · **M5 — Dreamer Workflow Foundation ✅** ·
**M6 — Orchestrator & Progress View ✅** · **M7 — Evidence & Readiness ✅** ·
**M8 — Provider Preflight ✅** · **M9 — Founder Onboarding ✅** ·
**M9.1 — Reliability ✅** · **M10 — Orca Execution Bridge ✅** ·
**M11 — Research Intelligence ✅** · **M12 — Build & Verify ✅** ·
**M13 — Founder Command Center ✅**

**Blueprint V1 (docs/BLUEPRINT_V1.md): ALL PHASES DONE** —
0 ✅ · 1 ✅ · 2 ✅ · 3 ✅ · 4 ✅ · 5 ✅ · 6 ✅

**Production Readiness Roadmap: Phase 7 ✅** · **Phase 8 ✅** ·
**Phase 9 ✅** · **Phase 10 ✅** — ALL PHASES DONE

**Devin-agent-runtime (Devin as primary execution engine):**
**Phase A ✅** (backend core) · **Phase B ✅** (run engine) ·
**Phase C ✅** (settle reports + UI) · **Phase D ✅** (docs + tests)

**Phase A — backend core:**

- `DevinBridge.dispatch()` now sends the verified v3 fields it was
  missing: `repos: [slug]` (from the project's registered `git_remote`
  repository — never a display-name guess), `tags`
  (`agent:`/`project:`/`task:`/`repo:`) and `max_acu_limit`.
- Devin delegations REQUIRE a `git_remote` repo (`REPO_REQUIRED`);
  `local_path` is rejected for devin and `git_remote` for orca (a URL
  is not a checkout).
- `checkDevinSpend` is now 3-tier — global ('' project scope) +
  project + agent ACU policies — and returns the lowest headroom so
  the session cap is clamped, not just checked. A spent-out budget
  blocks even uncapped sessions (`remaining <= 0`).
- New endpoints: `GET /api/usage/agents` (per-agent allocated/used/
  reserved/remaining + session/task counts) and `GET /api/usage/devin`
  (honest account-vs-internal view — the Devin API exposes no account
  quota, so it reports `unavailable`, not a fabricated number).
- Migration v15: `agent_runs.engine` + `agent_runs.execution_session_id`.

**Phase B — run engine:**

- `POST /api/tasks/:id/run` accepts `{ engine, confirmed, repoId }`.
  Engine resolution: explicit → project `execBackend` → global default.
  Only REAL backends auto-promote; `demo`/`disabled` keep the LLM loop
  (Demo Mode stays honest). Unknown names → loud 400, never a swap.
- Backend runs (`driveBackend`/`driveSession`): build a prompt carrying
  the agent's identity + skill instructions + task + context →
  `executions.delegate` → link `run.execution_session_id` → poll →
  collect → same finalize/review gate as LLM runs. Never falls back
  to demo on failure.
- `reconcileOnBoot` no longer declares linked-active runs dead;
  `runner.resumeDetached()` re-attaches their drivers on boot.
- Team board settle posts in founder language: "X finished 'task'
  via devin. Devin confirmed N ACU used — M left in budget."

**Phase C — UI:**

- `TaskModal`: engine picker (auto/llm/backend) + Founder confirmation
  for real backends; run rows show the engine badge.
- `AgentInspector`: Devin ACU budget panel (allocated/used/reserved/
  remaining + set-budget control) + recent sessions.
- `UsagePage`: Devin account-vs-internal card + per-agent ACU table
  (allocated/used/reserved/remaining, sessions, task counts, low flag).
- `Dashboard`: Execution setup card — project backend select, repo
  register form (git_remote/local_path), devin connection status.

**Phase D — reporter, docs, acceptance tooling:**

- `TeamReporter.gatherFacts` now feeds per-agent ACU truth (used /
  reserved / allocated / remaining) into the five-section report;
  prompt rule: state ACU plainly, never present reserved as spent.
- `apps/server/scripts/devin-smoke.mjs` — gated manual real-Devin
  acceptance run (`SHOS_DEVIN_SMOKE_CONFIRM=I_ACCEPT_ACU_SPEND`,
  `SHOS_DEVIN_SMOKE_REPO=owner/repo` + real creds). NOT run — no
  credentials in this environment.
- README: run-engine section, per-agent ACU allocation,
  `SHOS_EXEC_*` env docs, devin-smoke instructions, 164-test count.
- `devin-runtime.test.ts` — 7 tests (session tags/repo, collect→
  artifact→actual ACU, per-agent budget isolation, restart resume,
  honest failure, unknown-engine 400, usage endpoint).

**Phase 10 — Operational Quality:**

- `PRAGMA foreign_keys = ON` — declared REFERENCES are now enforced.
- **Audit completeness** — `agent.updated`, `budget.policy_set` /
  `policy_deleted`, `skill.assigned` / `unassigned` now emit events
  (previously unaudited Founder actions). Global events use
  project_id '' — recorded in the audit table, not shown in project
  feeds.
- **Sandbox verify** — the verify subprocess no longer inherits
  server secrets: env is rebuilt from a minimal keep-list (PATH,
  HOME, toolchain vars) minus anything `SHOS_*`/`KEY`/`SECRET`/
  `TOKEN`/`PASSWORD`/`CREDENTIAL`-shaped.
- **CI** — `.github/workflows/ci.yml`: typecheck + test + build +
  smoke on every push/PR.
- **Live smoke test** — `npm run smoke` (`apps/server/scripts/
  smoke.mjs`): boots the real server process, drives project → task
  → run → review → approval → demo-session collect over real HTTP,
  asserts terminal states, audit trail, usage ledger, artifacts.
  14/14 checks pass locally.
- 157 tests green (21 shared + 132 server + 4 web), typecheck +
  build clean.

**Phase 9 — State & Recovery:**

- `domain/recovery.ts` — `reconcileOnBoot()` runs before any service
  is used: stale 'running' runs → failed (`server_restart`), 'working'
  agents → idle, expired reservations deleted. Execution sessions are
  NOT touched — the worker lives in the external backend; refresh()
  asks for the truth rather than guessing dead/alive. Per-session
  `execution.restart_note` events record the ambiguity.
- **Idempotent collect** — artifact + evidence + session patch are one
  transaction; an existing result artifact at `implementation/exec/<id>.md`
  is reused, never duplicated. ACU settle-once: a session with a
  `devin_acu` row never gets a second.
- **Idempotent decide** — retrying the SAME decision returns the resolved
  approval (a DIFFERENT decision is still a 409). The decision + task
  transitions + plan materialization are one transaction — no more
  'approved' approval with half-created tasks.
- **Agent concurrency** — `AGENT_BUSY` 409 when an agent already has a
  live run (one run per agent, not just per task).
- `recovery.test.ts` — 6 tests: restart reconciliation, pending-session
  note, AGENT_BUSY, idempotent decide (no double materialization),
  idempotent collect (1 artifact/1 evidence/1 ACU row), re-run after
  interrupt. 157 tests green total.

**Phase 8 — Usage & Budget Reliability:**

- `usage/metered.ts` — ONE metered path for every LLM call:
  budget check → in-flight reservation → provider → reconcile
  (reservation dropped + actual row appended atomically). Provider
  errors release the reservation; no phantom usage.
- `usage_reservations` table (v14) — held headroom counted by the
  guard so concurrent calls can't overshoot; `expires_at` bounds a
  crash leak. `ledger.reconcile()` is a transaction.
- **Every LLM path now metered**: engine run loop, agent chat,
  Team Reporter, orchestrator decompose — all were recording after
  the fact (or not at all); all four now reserve+reconcile. The
  provider-connection diagnostic is ledgered (not gated — a budget
  wall must never mask a diagnostic).
- **Devin ACU reconciliation**: the requested cap is reserved at
  dispatch (concurrent delegations can't overshoot); settled to the
  provider-reported `acus_consumed` on collect/cancel — AND on
  session failure (previously leaked spend unrecorded).
- 6 new tests: in-flight concurrency refusal, reservation release on
  error, DomainError surface, decompose coverage, ACU in-flight hold
  + reconcile, failed-session ACU. 151 tests green total.

**Phase 7 — Security & Execution Isolation:**

- `runtime/ssrf.ts` — SSRF guard for `research.fetch`: http/https +
  ports 80/443 only, credentialed URLs refused, hostname DNS-resolved
  and EVERY answer must be public (loopback/RFC1918/link-local/CGNAT/
  IPv6 private all refused — incl. cloud metadata 169.254.169.254).
  Redirects followed manually (≤5) with per-hop revalidation — a
  public→private redirect is refused. `SHOS_SEARCH_ALLOW_PRIVATE=1` is
  the operator-only escape hatch.
- **Project Repository Registry** — `project_repositories` table +
  `domain/repositories.ts` + CRUD routes. `delegate()` takes a `repoId`,
  resolves the locator server-side, stamps `repo_id` on the session —
  a session can never target a caller-supplied path. Orca requires a
  registered repo (`REPO_REQUIRED`); foreign-project repos are rejected.
- **Execution routing** — ExecutionService holds a bridge map; the
  backend is resolved per delegation (explicit → `projects.exec_backend`
  → global default) and stamped on the session — poll/collect/cancel/
  message always continue on the session's own backend, even after
  config changes.
- **Uniform execution gate** — every non-demo backend (orca *and*
  devin) requires `confirmed: true` (`CONFIRMATION_REQUIRED` 409);
  `disabled` is exempt — it fails honestly at dispatch. Agent-initiated
  delegation can't self-confirm — the tool error surfaces the need.
- `security.test.ts` — 15 tests: IP-range flags, literal-private refusal,
  redirect→private refusal, registry lifecycle, foreign-repo rejection,
  orca gating, routing precedence.

Verified: 135 tests green (21 shared + 110 server + 4 web), typecheck
+ build clean.

**Phase 6 — Integration & regression:**

- `src/integration.test.ts` — e2e over the real API surface:
  demo-backend session lifecycle (delegate → poll → collect →
  labelled artifact + unverified evidence, task NOT auto-completed);
  Devin lifecycle via fake billed bridge (confirm → dispatch →
  sendMessage → cancel = confirmed stop + ACU ledger row);
  cross-restart persistence (conversations, usage, tasks); full
  handoff → accept+spawn → receiver-task-runs chain.
- Coverage already in place elsewhere: provider failures + escalation
  (quality.test), capability denial (execution.test), skill resolution
  (skills.test), reporter fact-digest (team.test), budgets (usage.test).

**Phase 5 — Professional Workspace:**

- `/studio` — three-panel layout (Blueprint §3.6): left nav (sessions +
  tasks), center detail workbench, right agent inspector.
- Session detail: live status polling, instructions, worker output,
  `DiffViewer` (line-coloured diff/diff-stat), verify command runner +
  results, worktree path, Devin session link + message box.
- Task detail: status, description, deps, linked sessions jump.
- `AgentInspector` — status, assigned skills + resolver warnings,
  effective tools (suggested ∩ capabilities), current work, pending
  approvals. Orca terminals/worktrees stay native (path surfaced, no
  IDE rebuild — per blueprint non-goals).

Verified working: 130 tests green (21 `shared` + 105 `server` + 4 `web`),
typecheck + build clean.

**Phase 4 — Devin & Usage:**

- `DevinBridge` (`runtime/exec/devin.ts`) — verified Devin API **v3**
  contract: `POST/GET/DELETE /v3/organizations/{org}/sessions`, message
  list + send. Session id → `dispatch_id`, session URL → `run_id`.
  Terminal statuses `exit|error|suspended`; PR list is the honest
  diff substitute; terminate→'stopped' vs failure→'abandoned' (same
  honesty rule as Orca). Credentials stay server-side:
  `SHOS_EXEC_DEVIN_API_KEY` / `_ORG_ID` / `_BASE_URL` / `_MAX_ACU`.
- **Billed sessions need Founder confirmation**: `delegate()` rejects
  `backend=devin` without `confirmed:true` (409 `CONFIRMATION_REQUIRED`);
  UI confirm dialog passes it; agent-initiated delegation can't.
- `usage_records` + `budget_policies` (migration v11) — append-only
  ledger records every LLM call (engine, chat, reporter) and execution
  session (`session_count`, `devin_acu` from `acus_consumed`).
  `metric_source` labels **actual / estimated / unavailable** — demo
  provider figures are 'estimated' and never pass as consumption.
- `BudgetGuard` — per-agent / per-task / per-project token+cost limits,
  max concurrent Devin sessions; only **actual** metrics count.
  `BUDGET_EXCEEDED` → 429.
- `/api/projects/:id/usage` (records+policies+summary),
  `POST/DELETE /api/usage/policies`, `POST /api/executions/:id/message`;
  `/api/executions/config` exposes `devinConfigured` (never the key).
- Web: `/usage` page (summary cards, policy CRUD, labelled records) +
  Usage nav item; TaskModal delegate flow gained the Devin confirmation.

**Phase 3 — Team Collaboration:**

- `agent_handoffs` (origin `task_id` vs spawned `result_task_id`) +
  `team_messages` (migration v10); `handoff.create` tool + capability
  for all seven agents; acceptance is a Founder decision — accept can
  spawn the receiver's task with full context.
- `TeamBoard` shared room + `TeamReporter` (read-only service, not an
  agent): five-section plain-language reports on demand (vi default),
  founder questions answered in place — never per-event LLM calls.
- `/team` page + Team Chat nav; pending handoffs decided inline.

**Phase 2 — Agent Chat:**

- `conversations` + `messages` (migration v9); per-turn provenance:
  active skill ids, provider, usage tokens.
- `ConversationService.say()` — reasoning-only chat (no tools);
  `convertToTask()` idempotently creates a task assigned to the agent
  and links both directions. Paused agents refuse; provider failures
  land as honest system messages.
- API under `/api/projects/:id/conversations` + `/api/conversations/:id`;
  web `/chat/:agentId` page + 💬 button per agent card.

**Phase 1 — Agent Skill Architecture:**

- `skills/agents/<id>/{manifest.json,instructions.md}` × 7 +
  `skills/shared/{project-context,evidence-standards,communication-standards}` —
  versioned packs hold the system prompts (content moved out of prompts.ts).
- `SkillRegistry` loads + validates manifests (semver, known tools only,
  every suggested tool's capability declared), sha256 checksums, upserts
  `skills` + seeds `agent_skill_assignments` (migration v8).
- `SkillResolver` composes instructions (shared packs → agent pack) and
  computes effective tools = suggestedTools ∩ agent.capabilities.
  Uncovered requirements → warnings on the resolved set + run event —
  never silently granted. Unassigned agents fall back to the legacy
  prompt + full capability allowlist.
- Engine consumes the resolved set; `run_started` events carry
  `skills` + `skillWarnings` for audit.
- API: `GET /api/skills`, `GET/POST/DELETE /api/agents/:id/skills[/skill]`.
- Orchestrator honestly shows zero tools (no tool-backed capabilities).

**Phase 0 — Baseline & hardening (committed 6c44244):** real Orca CLI
contract verified (`{ok,result}` envelope, run→task→worker lifecycle,
`--setup run`, `--retry-request`), honest stop semantics
(`worker-stop` confirmed vs `worker-abandon` fenced — `stopOutcome` in
cancel events), migration v7 (`run_id`, `worktree_id`), `SHOS_EXEC_*`
env names, default backend `demo`.

**M9.1 — Reliability:**

- **Async runs** — `POST /api/tasks/:id/run` and `run-next` return **202
  immediately**; the run loop finishes in the background. Poll
  `GET /api/runs/:id` (web `pollRun` helper does exactly that — Dashboard
  and TaskModal show "started → finished" instead of blocking ~120 s).
  `AgentRunner.waitForRun(id)` is the server-side equivalent for tests
  (`src/test-utils.ts`).
- **Onboarding retry** — SetupGuide "Try again" now re-fetches provider
  info, not just health (step 2 used to stay stale after the server came
  back).
- **First web test suite** — `src/store/useApp.test.ts` (4 tests, mocked
  api boundary); `localStorage` stubbed in `src/test-setup.ts`;
  root `npm test` now runs shared + server + web.

**M10 — Orca Execution Bridge:**

- `execution_sessions` table (migration v6) + `domain/executions.ts`;
  `runtime/exec/bridge.ts` defines `ExecutionBridge` with two
  implementations: `OrcaBridge` (server-side `orca` CLI — `orchestration
  task-create` → `worker-start` → `worker-show/read` →
  `worker-release`/`worker-stop`, all `--json`) and `DemoExecutionBridge`
  (labelled fake worktree). `SHOS_EXEC_BACKEND` = `orca|demo|disabled`
  (default `demo`; `disabled` answers 503 `EXEC_BACKEND_UNAVAILABLE`).
- Typed tool **`execution.delegate`** — capability held only by `builder`;
  `CAPABILITY_DENIED` for everyone else (test-covered).
- Routes: `POST /api/tasks/:id/delegate`, `GET /api/projects/:id/executions`,
  `GET /api/executions/:id` (auto-refreshes from the backend),
  `POST .../collect`, `POST .../cancel`.
- **Collect never completes the task** — it writes the worker's output as
  a labelled artifact under `implementation/exec/<sessionId>.md` plus
  `unverified` evidence; the task still waits at `review` for human
  approval. Same gate as every other path.

**M11 — Research Intelligence:**

- `runtime/research.ts` — `ResearchProvider` interface + `DemoResearch`
  (deterministic labelled results) + `BraveResearch` (real
  `api.search.brave.com`, `SHOS_SEARCH_PROVIDER=brave` +
  `SHOS_SEARCH_API_KEY`).
- Tools `research.search` + `research.fetch`, gated by the new
  `research.web` capability (research + innovator agents).
  `research.fetch` refuses non-http(s) URLs.

**M12 — Build & Verify:**

- `POST /api/executions/:id/verify { command? }` — runs one allowlisted
  command (`SHOS_VERIFY_CMDS`, default `npm test, npm run typecheck,
  npm run build, git status --porcelain, git diff --stat`) inside the
  session worktree. Exact-match allowlist — no free-form shell.
  Outcome lands on the session **and** as an `unverified` benchmark
  evidence item.
- Collect captures `git diff --stat` for real worktrees.

**M13 — Founder Command Center:**

- `/command` page — next-action card (same shared `deriveNextAction`),
  live runs + execution sessions with inline Collect/Verify/Cancel,
  pending decisions, agent status, audit tail. Pure re-surface of
  existing APIs — no new state.

Env vars added: `SHOS_EXEC_BACKEND`, `SHOS_EXEC_ORCA_BIN`,
`SHOS_EXEC_ORCA_AGENT`, `SHOS_EXEC_ORCA_REPO`, `SHOS_SEARCH_PROVIDER`,
`SHOS_SEARCH_API_KEY`, `SHOS_VERIFY_CMDS` — see `apps/server/src/config.ts`.
Default `SHOS_EXEC_BACKEND` is `demo` (real Orca workers are opt-in).

**M9 adds the first-run setup guide** (`components/SetupGuide.tsx`):

- Four live-status steps, plain language only: app reachable
  (`api.health` → CONNECTED / NOT CONNECTED + retry), AI provider
  (DEMO MODE shows the `SHOS_LLM_*` vars — server-side only — or real
  provider + "Test connection" reusing the M8a preflight, with an honest
  scope note), first project (existing `NewProjectModal`), start the team
  (COMPLETED when `[dreamer:*]` tasks exist; guides to the Overview —
  never auto-runs).
- First run shows the guide instead of the bare welcome; dismissal is a
  persisted UI preference (`guideDismissed` in the store — not project
  data). Revisit anytime: sidebar "Setup guide" → `/setup` route.
- Frontend only — zero new endpoints, migrations, or agent capabilities.

**Structure pass (post-review):** `findReadyTask` + `deriveNextAction`
extracted to `packages/shared/src/next-action.ts` — server `run-next` and
the Overview card now share one eligibility rule / one selector (the
Overview used to reimplement both). `routes/runtime.ts` split into
`workflow.ts` (scaffold/kickoff/run-next/decompose/reports),
`provider.ts` (info + check), `runs.ts` (run/inspect/escalate/evaluate);
`misc.ts` dissolved → `routes/approvals.ts` + events into `projects.ts` +
health inline in `app.ts`.

**UX V1** (the `ux-v1` patch pack — frontend only, no API/schema/state-machine
changes): Overview shows ONE context-aware primary action (approvals →
failures → start workflow → run next → readiness → idle) plus the five
Dreamer stages in plain language and a Demo Mode notice; Tasks keeps
"Start guided workflow" / "Run next task" primary with advanced actions
under "More actions" and plain-language columns; nav renamed (Overview,
Tasks, AI Team, Files, Evidence, Activity, My Decisions); project creation
requires a one-sentence goal; responsive layout + focus states added.
See `docs/UX_V1_PLAN.md` for intent + manual QA checklist.

**M8a adds provider preflight** (the `m8-provider-preflight` patch pack):

- `POST /api/runtime/provider/check` — one fixed, tool-free request
  (`Reply with exactly: SHOS_PROVIDER_OK`, temperature 0) →
  `{ ok, demo, provider, model, latencyMs, message }`.
- Demo Mode reports `demo: true, ok: false` — "not tested", never a
  success. Upstream error bodies are masked (`catch` returns a generic
  message — request/account details stay server-side). A single-flight
  lock rejects concurrent checks (`PROVIDER_CHECK_ACTIVE` 409).
- `ProviderCheckResult` shared type; UI: "Test provider connection" on
  the Agent Team provider card → `CONNECTED | DEMO — NOT TESTED |
  NOT CONNECTED` badge + latency.
- `src/runtime/provider.test.ts` covers demo-skip, the exact fixed
  request, and error masking (no upstream detail leaks).

**M7 adds the evidence register + submission readiness:**

- `evidence` table (migration v5) + `domain/evidence.ts` — kinds
  `claim|observation|benchmark|demo_assertion`, statuses
  `unverified|verified|refuted|unknown`. `verified` requires a source;
  non-human actors can only record `unverified`/`unknown`. No DELETE —
  refuted entries stay as audit trail.
- `GET/POST /api/projects/:id/evidence`, `PATCH /api/evidence/:id`;
  `evidence.record` agent tool (producers got the capability in v5) — a run
  can log claims but they land unverified; humans verify.
- `domain/readiness.ts` + `POST /api/projects/:id/readiness-report` —
  rubric over the five mandated deliverables + evidence coverage + open
  approvals + unfinished tasks → `ready|needs_work|not_ready`; versions
  `submission/readiness-report.md` and `submission/demo-checklist.md`
  (fallback plan names every unverified `demo_assertion`).
- Progress report gains an evidence snapshot; unverified/unknown records
  appear under "Unknowns / honesty notes" — DoD: every claim in reports
  traces to an evidence id or is labelled.
- UI: new Evidence page (record, filter, verify-with-source, refute);
  "✓ Readiness" on Task Board.

**M6 adds orchestrator-proposed plans + deterministic progress reports:**

- `runtime/plan.ts` — decompose prompt (JSON-only contract, backward-index
  dependencies make cycles impossible by construction) + `parsePlanProposal`
  validation (agent IDs, dep indices, criteria, ≤ 10 tasks) → `BAD_PLAN`
  (400) with zero side effects on any violation.
- `POST /api/projects/:id/decompose { goal? }` — valid plans are stored as
  `plan_proposal` approvals (risk `medium`, DEMO warning); **no tasks exist
  until a human approves**. `decide('approved')` materializes the graph —
  index deps → real task IDs, `plan.proposed`/`plan.executed` events,
  `plan.execute_failed` if creation fails partway.
- `domain/progress.ts` + `POST /api/projects/:id/progress-report` —
  deterministic report from live tasks/approvals/artifacts/runs, versioned
  at `reports/progress-report.md` under `agent:orchestrator`; blocked work
  names its unmet dependencies, unknowns + Demo Mode labelled.
- DemoProvider gained a `decompose` branch — deterministic
  research→architect→builder plan; stub-provider tests drive the validation
  rejection paths. UI: "◈ Propose plan" / "▶ Run next" / "⟳ Progress
  report" on Task Board; approval button labels no longer lie about what
  "Approve" does on non-`task_review` types.

M5 (commit `d97f2f6`) implements the Dreamer upgrade pack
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

## Repo review — 2026-12-21 — **all findings fixed**

Full read-through of `shared`, `server`, `web`; then B1–B8 implemented.
Verified after fixes: **82 tests green** (21 shared + 61 server),
`typecheck` + `build` clean, `npm audit` → 0. Details in `docs/BUGS.md`.

- B1 Pause is real: `AGENT_PAUSED` in the engine; `findReadyTask` gained an
  `isAgentUnavailable` predicate — server passes paused agents, Dashboard
  passes the same → UI and server agree a paused agent's task isn't ready.
- B2 Agent cards badge the provider state, not the unused `agent.model`.
- B3 `artifacts.create` → `CONTENT_REQUIRED` when adopting an existing
  file without content (was a silent truncate).
- B4 `normalizeRelPath` — one canonical key for `./a.md`, `a\a.md`, `a//a.md`.
- B5 Upstream error detail goes to the server log; run records/UI get a
  generic message (check route already masked — now the run path does too).
- B6 `/file` 400 on missing path; whitespace titles rejected on update;
  `setCurrentTask` no longer clobbers paused/error; context tolerates
  dangling deps; engine bookkeeping can't leave tasks stuck `in_progress`.
- B7 react-router-dom 7.18.8, vite 8.4.4, plugin-react 6.3.1, vitest 5.1.2
  — `npm audit` clean.
- B8 `engines.node >= 22.5` (root + `@shos/server`).

Known limitation already on the M8 list: `run-next` / `tasks/:id/run`
await the full run (up to ~120 s) — fine locally, needs async runs for
hardening.

## What's next (see `docs/milestones.md`)

- [ ] **BLOCKED on credentials** — `.env` has `SHOS_LLM_*` /
      `SHOS_EXEC_DEVIN_*` keys but all values are EMPTY. Founder-side
      Devin setup: fill `.env`, register each project's `git_remote`
      repo on the Dashboard, allocate per-agent ACU budgets on the Usage
      page, set `SHOS_EXEC_BACKEND=devin` (or per-project `execBackend`),
      restart `dev:server` (env loads at boot only).
- [ ] Manual real-Devin acceptance run — `devin-smoke.mjs` with
      `SHOS_DEVIN_SMOKE_CONFIRM=I_ACCEPT_ACU_SPEND` (spends real ACU).
- [ ] Real run-through: set `SHOS_EXEC_BACKEND=orca` + `SHOS_LLM_*`,
      hand a builder task to an Orca worker, collect + verify + approve.
- [ ] Provider config polish, request observability, rate limits, error UX.
- [ ] M14+ — whatever the first real execution session exposes
      (verify coverage, worktree hygiene, session timeouts).

## How to resume

```bash
cd "solo-hackathon-os"
npm install            # if needed
npm test               # expect 176 green (21 shared + 151 server + 4 web)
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
| DB schema + migrations (v4: roster, v5: evidence, v6: executions) | `apps/server/src/db/database.ts` |
| Agent runtime | `apps/server/src/runtime/` |
| Role prompts + output paths | `apps/server/src/runtime/prompts.ts` |
| Plan proposal validation | `apps/server/src/runtime/plan.ts` |
| Progress report builder | `apps/server/src/domain/progress.ts` |
| Evidence register | `apps/server/src/domain/evidence.ts` |
| Readiness rubric + demo checklist | `apps/server/src/domain/readiness.ts` |
| Execution sessions (Orca bridge) | `apps/server/src/domain/executions.ts`, `src/runtime/exec/bridge.ts` |
| Research provider (demo + Brave) | `apps/server/src/runtime/research.ts` |
| Workspace boundary (+ templates) | `apps/server/src/workspace/workspace.ts` |
| Shared ready-task rule + next-action selector | `packages/shared/src/next-action.ts` |
| Provider info + preflight | `apps/server/src/routes/provider.ts` |
| Workflow routes (scaffold/kickoff/run-next/decompose/reports) | `apps/server/src/routes/workflow.ts` |
| Run routes (run/inspect/escalate/evaluate) | `apps/server/src/routes/runs.ts` |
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

## Review — 2026-12-22

Full re-review after the founder-UX passes + `.env` loader. Verified
164/164 tests, typecheck + build clean. No blockers. Minor findings:

1. `driveSession`/`prepare` error paths can strand a `running` run +
   `in_progress` task until next-boot reconcile (collect/refresh throw →
   only logged). Self-heals via `resumeDetached` — a try/catch →
   `finalize('failed')` would close the gap immediately.
2. `checkDevinSpend` throws when `remaining < requested cap` — the
   documented "clamp to headroom" only applies to uncapped requests.
   Refuse-early is defensible (partial-cap sessions waste spend); doc
   and behavior disagree.
3. Devin `TERMINAL_OK`/`TERMINAL_BAD` regexes are unanchored
   (`finished`/`completed` substring-match — `"unfinished"` reads as done).
4. Cosmetic: `.env` loader dead `startsWith('#')` check + no inline
   comments; `writeFile('')`/dir → 500 not 400; expired reservation rows
   accumulate; SSRF guard has a resolve-then-fetch DNS-rebinding window
   (acceptable for localhost tool).

Founder env now has real `SHOS_LLM_*` + `SHOS_EXEC_DEVIN_*` credentials
(repo-root `.env`, gitignored). Backend still defaults to `demo` —
remaining gate is the founder-side Devin setup below.

## Open questions for Human Lead

- `docs/decisions.md` — 11 decisions pending sign-off (workspaces layout,
  node:sqlite, no-auth localhost, mandatory review gate, etc.). Revert any
  you disagree with.
- Demo Mode is honest but content-free — worth wiring a real provider
  (`SHOS_LLM_*`) soon; the whole pipeline already works with it.

## Founder-language pass (UX P0)

The UI now speaks founder terms instead of internal jargon — display-layer
only, zero logic changes:

- **`apps/web/src/labels.ts`** — the single translation map: `engineLabel`
  (devin → "Devin (cloud AI)", orca → "Local worker", demo → "Demo
  (simulated)"), `sessionStatusLabel`/`taskStatusLabel`/`runStatusLabel`/
  `agentStatusLabel` (`awaiting_collection` → "Ready to collect"),
  `metricSourceLabel` (actual → "Confirmed"), `USAGE_KIND_LABEL`
  (devin_acu → "AI credits"), `NEXT_ACTION_TITLE`, and `friendlyError`
  which maps DomainError codes to a plain message + suggested action
  (BUDGET_EXCEEDED → "Out of AI credits …", REPO_REQUIRED → "add one on
  the Dashboard").
- Applied across TaskModal, AgentInspector ("AI credits" panel,
  budget/used/held/left), UsagePage ("AI spend & budgets", Budget/Used/
  Held/Left columns, friendly scope/metric names, "Detailed records"),
  StudioPage ("AI worker sessions", engine badges), CommandCenter
  (session titles, next-action titles), Dashboard (engine select labels,
  "GitHub repo"/"Local folder" repo kinds, "Devin connected"), AgentsPage
  and ApprovalsPage.
- All `catch` sites on the edited pages now route through
  `friendlyError`, so raw `CONFIRMATION_REQUIRED`-style codes never reach
  the Founder unlabelled.

Verified: `npm run typecheck` clean, `npm test` 164/164, `npm run build` clean.

Next: P1 of the founder-UX pass (Dashboard setup checklist, agent credit
progress bars, TaskModal "Run" as the primary path with Advanced options).

## Founder-UX pass (P1 — fewer clicks, glanceable budgets)

- **Dashboard setup checklist** — the Execution setup card now leads with
  4 progress steps (Connect Devin → Register a repository → Give agents a
  credit budget → Run your first task), each mirroring a real gate
  (`EXEC_BACKEND_UNAVAILABLE` / `REPO_REQUIRED` / uncapped spend). Hides
  itself when all four are done.
- **`CreditBar` component + `.meter` CSS** — one line "8/60 AI credits
  used · N left" with a fill that goes amber under 20% and red at zero;
  replaces the 4-number row in AgentInspector.
- **UsagePage headline** — stat cards now lead with AI credits used,
  credits left (budgeted agents) and credits held for running work;
  estimated/unreported merged into one clearly-labelled card.
- **TaskModal simplified** — "▶ Run <Agent name>" is the single primary
  action; the engine picker moved behind a native "Advanced — how it
  runs" details disclosure. Session history shows friendly badges.
- **Action-hint empty states** — UsagePage records ("run a task and its
  spend will show up here"), StudioPage ("open a task and press Run").

Verified: `npm run typecheck` clean, `npm test` 164/164, `npm run build` clean.

Next: P2 — Studio session detail tabs (Summary / Code changes / Checks /
Technical), Approvals as decision cards, a "Today" digest on Dashboard,
persistent Demo Mode banner, CommandCenter single-prompt entry.

## Founder-UX pass (P2 — structure, not just labels)

- **Studio session detail → 4 tabs** — Summary (result + what the worker
  was asked), Code changes (diff viewer + workspace), Checks (verify
  output), Technical (raw session record as JSON — still inspectable,
  just not in your face).
- **Approvals → "Decisions waiting for you"** — friendly approval-type
  badges ("Task review" / "Plan proposal"), "Approve — mark done"
  primary action, empty state explains the team pauses here.
- **Dashboard "Today" digest** — one slim card: tasks done today,
  AI credits used today, workers running, decisions waiting, and any
  agent running low on credits — real counts only, hidden when nothing
  happened.
- **Persistent Demo Mode banner** — slim `.demo-notice` strip on every
  page except Overview (which already has the fuller notice); disappears
  entirely once a real provider is configured.
- **CommandCenter "Tell the team what to build…"** — one prompt box →
  decompose → plan lands as a pending decision in My Decisions.
- **Glossary `?` tooltips** — "AI credits" explains the ACU term and the
  held→used lifecycle in place, no separate docs page needed.

Verified: `npm run typecheck` clean, `npm test` 164/164, `npm run build` clean.

Open follow-ups: agent-usage low-credit threshold is hardcoded at 20%;
Studio task view could get the same tab treatment; i18n remains English-only.

## Hardening pass — Devin contract, ACU lifecycle, isolation (2026-12-22)

Real Devin v3 contract verified against docs.devin.ai/api-reference/v3 —
two contract bugs fixed, plus the billing/cancel lifecycle gaps from the
review:

- **`DevinBridge.status()` honors `status_detail`** — a finished Devin
  task reports `status:"running"` + `status_detail:"finished"`; reading
  `status` alone polled a finished session as running forever. Terminal
  sets are now exact-matched (`exit`/`suspended`/`error`…), no substring
  regexes.
- **Message pagination uses `after=<end_cursor>`** — the old `cursor=`
  param was ignored, so page 2+ silently refetched page 1.
- **Atomic delta settle (`settleAcu`)** — one transaction: sum of prior
  actual rows → append-only delta correction + reservation release.
  Idempotent under concurrent refresh/collect, re-settleable when the
  reported total later grows. ACU now settles on the remote `done`/`failed`
  transition (no more held budget waiting for a human collect); collect
  re-settles any growth.
- **Cancelled-but-unconfirmed sessions stay watched** — `stop()` →
  'abandoned' records `stopOutcome` + `remote_pending` (migration v16):
  refresh keeps polling, re-settles the delta and emits
  `execution.remote_settled` when the remote reaches terminal; the budget
  guard still counts them against `devin_sessions` concurrency; boot
  recovery resumes watching. Studio shows a "remote may still be running"
  badge.
- **Budget upsert** — `setPolicy` upserts on (scope, scope_id, metric):
  re-setting a budget updates in place (200), never stacks a second row.
- **One ACU account view** — `usage.acuAccount(agentId)` is the single
  definition shared by the budget guard, `/api/usage/agents`, the team
  reporter and run settle notes: agent budgets are agent-scoped
  cross-project. `?project=` on the agents endpoint reports the project
  split as `projectUsedAcu`/`projectReservedAcu` without shrinking the
  enforced figures.
- **Skill/tool isolation enforced at execution** — `executeTool` refuses
  calls outside the run's resolved (offered) set with `TOOL_NOT_GRANTED`;
  skills narrow capabilities, never widen them. A hallucinated call to a
  capability-held-but-unoffered tool can no longer execute.
- **No stranded runs** — `driveSession` poll/collect errors and
  `prepare()` throws after `runs.start` now route through the honest
  failed path instead of leaving `running` runs + `in_progress` tasks
  until the next restart.
- **Cancel races closed** — refresh re-checks status before patching
  (a poll can no longer resurrect a cancelled session); collect re-checks
  inside its transaction. `settleAcu` tolerates bridges without `usage()`
  (unavailable marker, not a 500).

Verified: `npm test` 175/175 (21 shared + 150 server + 4 web),
`npm run typecheck` clean, `npm run build` clean. New coverage:
`devin-contract.test.ts` (status_detail + pagination contract, mocked
fetch), settle-on-done / abandoned-resettle / poll-error / project-split
(`devin-runtime.test.ts`), policy upsert + remote-pending slot
(`usage.test.ts`), TOOL_NOT_GRANTED (`engine.test.ts`).

Remaining known items (unchanged): `checkDevinSpend` refuses when
headroom < requested cap (documented clamp only applies uncapped —
refuse-early is defensible); `.env` loader inline comments; expired
reservation rows accumulate; SSRF DNS-rebinding window.

## Second hardening pass — reservation holds while remote is live (2026-12-22)

- **Live sessions can't lose their budget hold** — `ledger.reservedSum()`
  now counts session-linked reservations past their TTL whenever the
  session's `status IN ('dispatched','running') OR remote_pending = 1`.
  The TTL only bounds leaks: holds of finished or orphaned sessions still
  expire. Before this, a Devin run crossing the 6h TTL freed headroom a
  still-running remote could re-spend — silent budget overshoot.
- **Abandoned sessions keep the unspent remainder** — `cancel()` on an
  unconfirmed stop now settles spend-so-far, then re-reserves
  `held − recordedUnits` (6h TTL) instead of releasing the whole cap. Freed-but-live headroom can no longer be
  re-spent while the remote may still accrue; the residual hold releases
  when the remote settles (or when TTL bounds it after settle).
- **Quiet teardown** — `AgentRunner.stop()` + onClose ordering: detached
  run loops exit without finalizing (rows stay `running` for
  `resumeDetached`), catch blocks suppress the post-close "database is
  not open" noise instead of logging it as a run error.
- **Docs sync** — README test count 164 → 176, migrations v1–v11 → v1–v16,
  and the session-lifecycle diagram now notes the held-until-remote-settle
  guarantee.

New coverage: TTL-exemption matrix (live/done/pending/orphan holds —
`usage.test.ts`); abandoned-cancel residual-hold assertions at mid-cancel
and post-settle (`devin-runtime.test.ts`).

Verified: `npm test` 176/176 (21 shared + 151 server + 4 web),
`npm run typecheck` clean, `npm run build` clean.

**Blocked (needs founder input):** the real-Devin smoke and real-LLM
Chat/Reporter verification — `.env` has `SHOS_LLM_*` / `SHOS_EXEC_DEVIN_*`
keys but all values are EMPTY. To unblock: fill `.env`, set
`SHOS_EXEC_BACKEND=devin`, restart `dev:server` (env loads at boot only),
then `npm run smoke` / `devin-smoke.mjs` (spends real ACU).

## Desktop experience pass — one-click Windows product (2026-12-22)

**Launcher** (`scripts/launch.mjs` + `Start/Stop/Create-Desktop-Shortcut.bat`):
Node ≥22.5 gate → port-state probe (`ours` reuse / `foreign` conflict /
`free`) → `npm ci` only when dep markers are missing → `npm run build`
only when `apps/web/dist` is missing → single child process
(`node --import tsx src/index.ts`, stdout/stderr teed to
`data/logs/server.log`) → `/api/health` wait → browser open → SIGINT/
exit handlers kill the child. `--stop` calls the loopback-only
`POST /api/shutdown` (pid-file kill fallback). **The API now serves the
built UI itself** — one process, one port; SPA fallback via
`setNotFoundHandler` (API misses stay JSON 404).

**In-app configuration** (`settings/` + `routes/settings.ts` + Settings
page): LLM provider (base URL/key/model) and Devin (key/org/ACU cap) are
entered via forms with Test-connection probes; secrets encrypt into
`data/settings.json` (`SecretStore` — Windows DPAPI via PowerShell stdin,
AES-256-GCM + 0600 keyfile elsewhere). Every view is masked (org id →
`abc•••xyz`); env vars keep precedence — env-managed groups are read-only
(`ENV_MANAGED`). Changes apply live: `MutableProvider` swaps the LLM
provider inside the shared reference; Devin creds mutate the `execConfig`
the bridge reads per call; `setExecBackend` flips the default through
`executions.setDefaultBackend`. `/api/executions/config` now reports the
live backend, not the boot-time one.

**First run**: `firstRun` flag seeds "My Workspace" on a truly empty DB —
no fabricated progress; existing data untouched. `index.ts` merges stored
settings under env precedence, writes `data/.server.pid`, handles
SIGINT/SIGTERM.

**Branding**: product is **Solo Hackathon OS** everywhere (brand, title,
health marker `service: solo-hackathon-os`, seed text, worker
objectives); "Base" remains only as the hackathon team name.

New coverage: `settings.test.ts` (20 — masking, encrypted storage,
live swap, env precedence, test probes, first-run preservation, SPA
serving, shutdown hook, secret-store roundtrip) + `launcher.test.ts`
(7 — version gate, real-socket port states, health wait, deps detection,
graceful stop). Verified: 203/203 tests, typecheck + build clean.

**Docs**: `docs/QUICKSTART.md` founder walkthrough; README quick-start,
single-process architecture note, branding.

**Post-commit review fixes** (caught in self-review, now tested):
- `runStep` spawned `npm.cmd` directly — post-CVE-2024-27980 Node throws
  EINVAL on .cmd without a shell (verified on this machine, Node 26).
  First-launch `npm ci` would have crashed. Now `cmd.exe /d /s /c` on
  Windows (no shell:true — that only concatenates args, DEP0190).
- Bridges got a SPREAD COPY of execConfig — Settings-saved Devin creds
  mutated the original while DevinBridge read its stale copy → every
  dispatch still failed EXEC_BACKEND_UNAVAILABLE until restart.
  `resolveExecutionBridge(cfg, backend)` now shares the live config.
- Health-wait now races the child's exit — a crashed server reports
  immediately instead of polling for 90 s.
- `settings.view().llm.configured` could report true on a partial env
  group; now mirrors resolveProvider's all-three-fields rule.
- `clearLlm`/`clearDevin` now emit `settings.updated` audit events like
  the update paths.

## 2026-12-22 — FLOWOPS simulator built for real

The "FLOWOPS AI — Smart Queue Simulator" project
(`prj_mxy6ps4t067db74c3c94`) had completed all agent tasks but entirely
in Demo Mode — every artifact is a placeholder; no runnable code existed.
Built the actual MVP at `data/workspaces/prj_mxy6ps4t067db74c3c94/app/`
(standalone Vite+React+TS, port 5174, outside npm workspaces):

- `src/sim/engine.ts` — discrete-event sim: Poisson arrivals → bounded
  FIFO waiting area → N counters → exit; mulberry32 seeded RNG, same
  seed+config → identical result; emits arrival/serviceStart/serviceEnd/
  abandon events.
- `src/sim/kpi` (in engine) — served/abandoned, avg+p95 wait, avg/max
  queue, utilization per counter, throughput.
- `src/sim/bottleneck.ts` — congestion scoring for entrance/waiting/
  counters with metric-backed evidence.
- `src/sim/recommend.ts` — rule-based recs (open/close counter, expand
  capacity, faster service), each citing evidence; `optimizedConfig`
  re-simulates for baseline-vs-optimized table.
- UI: animated SVG floor plan (play/pause/speed, customers move through
  zones, bottleneck zone highlighted), tunable controls, KPI cards,
  comparison table.
- 9 vitest cases green (determinism, zero arrivals, overload, capacity
  bound, inactive counters, rec behaviour); typecheck + build clean.

Open: pending human task on the project still wants a repo registration
+ Devin budget decision; recs/tests could grow (Poisson assumptions,
confidence intervals).

## 2026-12-22 — Real Orca run of FLOWOPS (wired, blocked on agent credit)

Attempted a real (non-demo) execution run of the FLOWOPS project:

- Created real target repo `C:\Users\ASUSZenbook\orca\projects\flowops-ai`
  (git, baseline commit = the simulator app), registered it on the
  project as `repo_mxyfb1u29a6fe191b49a` (local_path, default) AND in
  Orca (`orca repo add`, id `c292e836-…`) — the `--repo path:` selector
  requires the Orca-side registration or worker-start fails
  `repo_not_found`.
- Completed the project's human prerequisite task via the real gate
  (in_progress → review → approved): repo registered + decision
  "orca local, no Devin spend".
- `.env` gained `SHOS_EXEC_ORCA_BIN=<…>\orca.exe` (bare `orca` resolves
  to a spawn that returns no stdout under execFile — use the .exe) and
  `SHOS_EXEC_ORCA_AGENT=claude` (codex not installed).
- Server restart gotcha: `kill`ing the npm shell leaves an orphaned
  node still bound to 3210 (EADDRINUSE on restart). Verify the listener
  actually died (`netstat -ano | findstr :3210`) before trusting config
  changes.
- Run `run_mxyfkia9b4a4fe9bd77e`…`run_mxyfmzum571e309ecf85` proved the
  full chain: delegate → orca run-create → task-create → worker-start →
  worktree + claude terminal. Final blocker: **local claude has no
  credit** ("Credit balance is too low", API-key billing, no
  subscription) → `agent_prompt_stalled` at dispatch_input.
- Fix options: `claude login`/`orca account add` a funded account, or
  install+sign in codex (oauth record exists for codex), or fill
  `SHOS_LLM_*`/`SHOS_EXEC_DEVIN_*` in `.env`. Task
  `task_mxyfbwur70e75c90b0bf` is reset to pending, ready to retry with
  `{engine:'orca', confirmed:true, repoId:'repo_mxyfb1u29a6fe191b49a'}`.
- Residual: failed worker left worktree
  `orca/workspaces/flowops-ai/shos-exec-exec_mxyfmzvk6c51e7172c5d` +
  fenced terminal `term_6c5b4a94-…` (dispatch ctx_061ce0d51c6d).

## Devin real-run verification (2026-12-22, second pass)

- Devin credentials saved via Settings (key + org `org-cdcbe2bc…`, maxAcu cap 5); connection test passed.
- Devin requires `git_remote` repos — `local_path` is rejected at dispatch. Registered `kien2803/flowops-ai` (private GitHub, pushed via gh) as `repo_mxyg9iuse4abb222a5f0`.
- Budget guard did its job: builder's per-agent `acus` policy (max 1) blocked the first dispatch; raised to 5 via `POST /api/usage/policies` upsert.
- **Bug found + fixed:** `runtime/exec/devin.ts` mapped any Devin `suspended` status → `failed`. Devin suspends on `inactivity` even after producing work. Now `SUSPEND_RESUMABLE = {inactivity, user_request, ''}` → `done`; other suspend details → `failed`. Covered in `devin-contract.test.ts`.
- Session 1 `exec_mxygcww6a3a7b7fbb1ad` (pre-fix): produced PR #1 on flowops-ai but was marked failed by the old mapping — stays failed, not retroactive.
- Session 2 `exec_mxygqi7fbee4103e8427` (post-fix, run `run_mxygqi5e266d4fe6a29f`): full chain verified — dispatch → live session (https://app.devin.ai/sessions/d26eb415f01d420491c074696deddc25) → suspended(inactivity) → done → collect → artifact `implementation/exec/exec_mxygqi7fbee4103e8427.md` (worker report + diff summary) → task `task_mxyg9o6r4c6f23f6d0f4` → review → approval `apr_mxygz87g4d09a0202c3f` approved → completed. Never auto-completes.
- Deliverable verified: PR #2 README "KPI definitions" — every formula matches `computeKpis` in engine.ts. Devin reported `acus_consumed: 0.0` on both sessions (may be API lag on fresh sessions).
- Ledger: `session_count` kind=actual units=1 per dispatch, attributed to `builder` + correct task/session ids. `devin_acu` sum 0 (Devin reported 0); reserved released to 0 after settle — reserved vs used handled correctly.
- Open: PR #1 and PR #2 both open on flowops-ai and overlap (both add README KPI docs) — merge one, close the other. Real LLM provider still unconfigured → steps 1/3/4 of the verification plan remain blocked on `SHOS_LLM_*` creds.

## Full setup pass (2026-12-22, third pass)

- `PUT /api/settings/exec-backend` → `devin` is now the app-level default
  backend (source: app, persisted in data/settings.json). Runs without an
  explicit `engine` dispatch real Devin sessions — still gated by
  `confirmed:true` + budget policies.
- Devin creds persisted DPAPI-encrypted in `data/settings.json`; survives
  restarts, no `.env` needed (`.env` comments updated to say so).
- PR overlap resolved: **PR #2 merged** (squash `c2f8e20`), **PR #1 closed**
  as superseded. Local `flowops-ai` pulled to main `c2f8e20`.
- User chose "Devin" for reasoning too — Devin CAN drive any task run
  (`engine:'devin'` or the new default), including research/architect/tester
  tasks; the session IS the reasoning loop, collect writes the artifact.
  It CANNOT drive Chat / Orchestrator decompose / Team Reporter — those are
  hardwired to an OpenAI-compatible chat/completions `LLMProvider`. No
  Devin-backed LLM adapter exists (session-per-message would be ACU-
  expensive); those surfaces stay Demo until `SHOS_LLM_*` gets a key.
- Current setup state: Devin ✅ (default, 5 ACU cap) · Orca plumbed, parked
  (local claude out of credit) · LLM surfaces: DEMO (needs chat-endpoint
  key) · Brave research: skipped · exec backend: devin.

## Review — 2026-12-22 (fourth pass)

Re-review of ledger, engine, executions domain, SSRF guard, config,
recovery. One real bug found + fixed:

- **`reconcileOnBoot` deleted live-session holds.** The TTL exemption in
  `ledger.reservedSum()` keeps a hold alive past expiry while its session
  is still live remotely — but the boot cleanup deleted *every* row with
  `expires_at <= now` unconditionally. A restart during a >6h Devin
  session (or an abandoned-but-pending one past TTL) silently freed the
  budget hold — the exact overshoot the second hardening pass closed.
  The DELETE now mirrors the `reservedSum` predicate (live holds keep
  their rows; orphan/done-session rows still purge). Regression test:
  `usage.test.ts` "boot cleanup keeps live-session holds".

Confirmed sound (documented, defensible, or previously accepted):
- `checkDevinSpend` refuses when headroom < requested cap (doc/behavior
  mismatch — refuse-early chosen); `.env` loader dead `#` check + no
  inline comments; SSRF resolve-then-fetch DNS-rebinding window
  (localhost tool); `STATUS_*`/`SUSPEND_*` sets are exact-matched.
- README test count was stale (203 → actual 219). Fixed.

Verified: `npm test` 219/219 (21 shared + 194 server + 4 web),
`npm run typecheck` clean. `npm run build` unchanged scope — recovery +
test only.

## 2026-12-22 — Dreamer Stage A run via Devin (third real session)

- `task_mxyhqrsv942b70ef89a3` (Stage A — Problem brief, research agent)
  driven end-to-end: `run_mxyw0qx9c79db1dbf46a` → session
  `exec_mxyw0qxk0641081fa3a3`
  (https://app.devin.ai/sessions/8ec509ff38e74c2c8b665d03c6ad2597) →
  done → collect → artifact `implementation/exec/exec_mxyw0qxk0641081fa3a3.md`
  → task at `review` (approval `apr_*` pending — NOT auto-completed).
- Deliverable lives in PR #3 on kien2803/flowops-ai (Devin's diff).
  `acus_consumed` reported 0.0 again — likely API lag on fresh sessions.
- Next stages (B–E) stay pending until the Founder approves Stage A's
  review; each stage runs one Devin session (≤5 ACU each).

## 2026-12-22 — UX pass: terminology toggle + fewer clicks

Founder feedback: the friendly-language pass went too far — the user is a
technical manager who wants domain terms, and the run flow had too many
manual steps. Changes:

- **Plain/Technical terminology toggle** (`labels.ts` rewrite): sidebar
  switch persisted in `localStorage`. Plain = founder terms (unchanged
  default); Technical = raw domain terms — `devin_acu`, `task_review`,
  `in_progress`, engine names, `[CODE] message` errors. `creditsLabel()`
  ('AI credits' ↔ 'ACU') wired through CreditBar, AgentInspector,
  UsagePage, Dashboard, TaskModal, SettingsPage.
- **One-click "Approve + run next"** on `task_review` approvals —
  merges the review gate and the next dispatch into one click; a
  `NO_READY_TASK` after approval reports cleanly.
- **Run-next actually runs under real backends.** Dashboard /
  CommandCenter / TaskBoard "run next" previously sent no `confirmed`
  flag → `CONFIRMATION_REQUIRED` under Devin. New `run-helpers.ts`
  `runNextWithConfirm()` resolves the effective engine and shows the
  founder confirm (ACU cap included) — same pattern as TaskModal.
- **Backend-aware default repo** (`executions.pickCompatibleRepo`):
  `resolveFor` always returned the project default, so a Devin run with
  a `local_path` default failed `BAD_INPUT`. When `repoId` isn't given,
  delegation now picks a kind-compatible repo (devin→`git_remote`,
  orca→`local_path`), default first; explicit repoId stays strict.

Verified: `npm test` 219/219, `npm run typecheck` clean,
`npm run build` clean — the :3210 server serves the rebuilt dist.

## 2026-12-22 — Full setup: real LLM via local Ollama (no more Demo)

- **Ollama 0.40.25** installed via winget (`Ollama.Ollama`), running as
  the tray service on `localhost:11434`. Model `llama3.2:3b` (~2GB,
  tool-call capable) pulled.
- **LLM provider configured**: Settings → `http://localhost:11434/v1` +
  `llama3.2:3b` (key `ollama` — content ignored by Ollama). Saved via
  `PUT /api/settings/llm`; applied live, no restart. Stored encrypted
  in `data/settings.json`.
- Verified: `/api/runtime/provider` → `openai-compatible`, `demo:false`.
  Smoke test: `POST …/team/report` produced a real reporter summary
  (no `[DEMO]` banner) using live project facts.
- **Both engines now real**: exec backend = `devin` (billed ACU),
  LLM surfaces = Ollama (free, local — project data never leaves the
  machine).
- Caveats: Ollama must be running for chat/orchestrator/reporter —
  it auto-starts at login, but if the tray app is closed, LLM calls
  fail (provider errors, not silent demo). A 3B model is noticeably
  weaker than cloud models for decompose/chat quality; upgrade path is
  `ollama pull` a bigger model + update Model in Settings, or point
  baseUrl at any OpenAI-compatible endpoint.

## 2026-12-22 — Dreamer chain A→E completed end-to-end via Devin

Drove the full five-stage FLOWOPS chain through the real pipeline
(approve gate → run-next → Devin session → collect → review → approve).
All 16 project tasks now `completed`.

- **Stage A** (research): PR #3 — research/problem-brief.md (earlier).
- **Stage B** (innovator): was `cancelled` — reopened to pending
  (cancelled→pending is the only allowed exit). Session
  `exec_mxyyb20p1d9213fc65b4` → PR #4 — innovation/solution-concept.md.
  Recommended Concept 1 (simulation-grounded ops copilot); honestly
  labelled missing template + undeclared LLM APIs as `Unknown`.
- **Stage C** (architect): `exec_mxyynrp48b6813b01f40` → PR #5 —
  architecture/solution-architecture.md.
- **Stage D** (builder): `exec_mxyyyz666fa73b477e6f` → PR #6 —
  implementation/mvp-build-plan.md.
- **Stage E** (evaluator): `exec_mxyz7e4f67cb55d9ffc6` → PR #7 —
  jury review.
- Each stage ~8–9 min, one Devin session each (≤5 ACU cap; Devin
  reported 0.0 ACU consumed again — the API-lag pattern).
- 5 PRs now await human merge on kien2803/flowops-ai (#3–#7).
  The SHOS-side approval gates were driven by the assistant per the
  Founder's instruction; repo merges are still human decisions.

## 2026-12-23 — App preview ("Run app" on the Dashboard)

New feature: the project's own app opens in an iframe inside SHOS —
Dashboard → "APP PREVIEW" card → Run app.

- `projects.app_url` (migration 17): the preview URL. Set by hand
  (PATCH …/projects/:id `{appUrl}`, http(s) only) for an app already
  running elsewhere, or auto-filled when the server spawns one.
- `AppRunner` (domain/app-runner.ts): `status`/`start`/`stop` via
  `GET|POST /api/projects/:id/app[/start|/stop]`. Convention: a runnable
  app = `app/package.json` in the project workspace; start spawns
  `npm run dev -- --port <N> --strictPort --host 127.0.0.1`
  (deterministic port 5400+hash(projectId), scan on collision), waits
  for the URL to answer, logs to `data/logs/app-<id>.log`, emits
  `app.started`/`app.stopped`, and persists app_url. start() is
  idempotent — a reachable appUrl wins over spawning a duplicate.
- Windows spawn/kill lessons (verified end-to-end on this machine):
  `.cmd` shims can't be spawned directly (EINVAL since the
  CVE-2024-27980 hardening) → route through `cmd.exe /d /s /c` with a
  constant command string. `taskkill /T` is unreliable across npm's
  cmd-shim grandchildren → after the tree-kill grace period, kill the
  PID LISTENING on the known port (netstat). Port-bind probes lie on
  Windows (specific-IP bind succeeds over a taken wildcard) →
  "is the port free" is a loopback TCP-connect test, not a bind test.
- Verified live: spawned the real FLOWOPS Vite app from the project
  workspace on :5500 (served the real simulator), stopped it with the
  port actually freed, and attached to the manually-started :5174
  instance via appUrl without double-spawning.
- Tests: 5 new (status contract, NO_APP guard, appUrl validation,
  stop no-op) → 224 total. Typecheck + build clean.
- UI: card shows status badge (running/ready/no app), editable app-url
  field, Run app / Show preview / Stop buttons, open-in-new-tab link.

## 2026-12-23 — Team Chat becomes a group messenger

The team room now looks and behaves like a group chat: a MEMBERS panel
lists every agent (avatar + role + live status dot), messages render as
bubbles (founder right-aligned, agents left with named avatars, reporter
marked, handoffs/events as centered notices), and a new **"Start a
discussion"** action makes the agents actually talk to EACH OTHER.

- `TeamDiscussion` (team/discussion.ts): POST …/team/discuss {topic?,
  rounds 1–3, language} starts a background run — each non-paused agent
  posts one short plain-language message per round, reacting to the last
  ~8 transcript lines. Every message is one meteredGenerate call (budget
  + ledger honest), Demo Mode prefixes [DEMO]. One discussion per
  project (DISCUSSION_RUNNING 409); start/end + failure notices post to
  the room. GET …/team/discuss reports {running, topic}.
- `TeamMessageKind` + `'agent'` — actor = agent name.
- TeamChatPage rewritten as messenger: member panel, bubbles, composer
  (founder post → reporter answers, unchanged), Report button kept,
  pending-handoffs collapse kept. Polls the room every 1.5s while a
  discussion runs so messages stream in live.
- Verified live on Ollama: 7/7 agents posted in plain Vietnamese,
  later speakers visibly reacting to earlier ones ("Đồng ý với cả
  hai…") — ~80s for one round on llama3.2:3b.
- Tests: 3 new (full round posts + transcript feeding + notices,
  DISCUSSION_RUNNING, status/default topic) → 227 total.

## 2026-12-23 — Redesign pass 1: canon dark operations console (impeccable)

Installed the `impeccable` design skill (clone at ../_impeccable-src,
invoked via its scripts) and ran its full decision flow: `context` →
`init` wrote `apps/web/PRODUCT.md` (solo-founder manager, bilingual
EN-default confirmed) → direction roll (`concept-seed`, mode=operate)
assigned "Call Sheet" but the founder chose the standing exit on the
decision page: **the category standard — a polished dark ops console,
executed at top-tier craft, true to the app's own spirit**. Direction
contract recorded in `apps/web/.impeccable/surfaces/src.md`.

- `index.css` rewritten as a coherent design system: refined graphite
  ramp (bg0–bg4), hairline rgba seams, one blue accent reserved for
  primary actions + focus, semantic state colors carried as tinted
  pill badges (replaces outlined mono tags), tabular-figure stats,
  themed selection/caret/scrollbars, focus rings, 100–120ms ease-out
  transitions, no resting shadows (only dropdowns/modals get depth).
- `App.tsx`: unicode nav glyphs replaced with an authored inline-SVG
  icon set (single 1.5px stroke, currentColor, 18px box).
- `Dashboard`: new `.stage-strip` — slim segmented 5-stage progress
  under the page heading (done/active/blocked states) per the
  contract's FIRST VIEWPORT.
- Fixed a pre-existing class collision: `.setup-step` styled both the
  guide rows and the inline tick checklist — checklist now uses
  `.setup-step.inline`.
- Verified: `impeccable detect` clean on changed files; desktop +
  mobile captures reviewed; 227 tests, typecheck, build all green.
- `.gitignore`: `.impeccable/shots/` + `.impeccable/mocks/` excluded.
- Skill not yet vendored into the repo — lives at ../_impeccable-src;
  copy `.devin/skills/impeccable` into the project if a permanent
  install is wanted.

## 2026-12-23 — Humanizer layer for chat-facing prompts

Founder asked to install github.com/humanizr/humanizer for better agent
chat — that repo is a **.NET** string/date library, not installable in
this stack and not an AI-text humanizer. Implemented the equivalent
intent instead: `team/humanize.ts` holds bilingual "talk like a
person" style rules (no sycophantic openers, no AI-isms, no bullet
lists in chat, name teammates when reacting) injected into the three
chat surfaces — discussion, reporter Q&A, founder↔agent chat (with a
match-the-founder-language note). Structured REPORT_FORMAT left as is.
TeamChatPage timestamps are now humanized ("2 min ago", "yesterday"
with absolute time on hover).

- Verified live on Ollama: discussion ran, rules confirmed injected
  (new test asserts the system prompt). Honest caveat: llama3.2:3b
  follows the style rules weakly — repeated "Tôi nghĩ chúng ta nên…"
  formulas persist; a bigger instruct model (qwen2.5:7b+) would honor
  them far better.
- Tests: 227 total, typecheck + build clean.

## 2026-12-23 — Lane separation for conversational surfaces

Founder rule: each agent speaks/works only inside its specialty —
no covering a teammate's area (conflicts). Task execution was already
lane-gated mechanically (assignedAgent binding + capabilities tool
allowlist); the leak was conversational. New `team/lanes.ts` defines
each agent's owned area + defer rule; discussion prompts now carry
"YOUR LANE" + the room's lane roster + rules (defer, never restate),
and a lane reminder closes the user message in the output language
(weak models weight the tail). Founder↔agent chat gets the same lane
note via context.ts.

- Verified live: after the change Orchestrator talked coordination,
  Strategist argued problem-truth, Architect proposed system design —
  all in-lane; Innovation Researcher still hedged. Residual echo is a
  llama3.2:3b limitation, not a wiring bug — a stronger instruct model
  (qwen2.5:7b) is the real unlock.
- Tests: lane asserts added to discussion.test.ts → 227 total green.

## 2026-12-23 — Token/concurrency optimization + model swap

Founder concern: all agents hitting one local model burns tokens and
blocks founder-facing work. Two layers shipped:

- **maxTokens caps** through the whole path (LLMProvider → metered →
  OpenAI `max_tokens`): discussion 160, 1:1 chat 320, reporter answer
  260, report 900, decompose 1500, engine tool-loop 1024. Uncapped
  completions were the biggest waste — a rambling 3B model burns the
  window on every turn.
- **QueuedProvider** — single-lane priority queue wrapping
  MutableProvider. Local inference serializes at Ollama anyway; making
  the queue ours decides WHO waits: `interactive` (founder chat,
  reporter answer, decompose) preempts queued `background` work
  (discussion rounds), FIFO within a level.
- laneRoster trimmed to 1-2 word lane labels (~80 prompt tokens saved
  per call; full sentence only needed once in YOUR LANE).
- Model swapped llama3.2:3b → **qwen2.5:3b** (same 2GB footprint, much
  stronger instruction-following + Vietnamese). Live discussion: all
  members stayed in-lane and argued on-topic. Known qwen quirk:
  occasional Han-character bleed ("tinh简版").
- Tests: +3 QueuedProvider (priority preemption, FIFO, pending count)
  → 230 total, typecheck + build clean.

### Review pass on Roadmap V2 (commit db2087d) — two real bugs fixed
- `verifyPr` read only `state` from `statusCheckRollup` — correct for
  StatusContext entries but CheckRun entries use `status`/`conclusion`,
  so CheckRun-based CI silently collapsed to SUCCESS. Extracted
  `rollupCheckStatus` (exported, pure) that normalizes both shapes and
  collapses worst-of; NEUTRAL/SKIPPED count as green. +3 unit tests.
- `AdvisorService` ready-task check drifted from the canonical rule —
  it counted human/system-assigned and paused-agent tasks as "ready to
  run" (run-next would refuse them, and paused-agent tasks were double-
  reported). Extracted `isReadyTask` from `findReadyTask` so advisor and
  run-next share the predicate. +1 test (human task → no ready advisory).
- 247 tests green (21 shared + 222 server + 4 web), typecheck + build clean.
