# Base Solutions — Product Blueprint & Technical Architecture V1.0

> Source: founder-supplied blueprint (2026-12-21). This file is the canonical
> product spec; `docs/milestones.md` tracks the phase-by-phase delivery.

**Product category:** Founder-centric AI Workforce Workspace
**Vision:** One Founder. A specialized AI workforce. One professional workspace. Full operational control.

## Core decisions

| Dimension | Decision |
|---|---|
| Agent architecture | Hybrid (reasoning provider + execution provider) |
| Communication | Individual Agent Chat + Team Chat |
| Coding execution | Devin API v3 (cloud) |
| Local execution | Orca CLI adapter |
| Coordination | Orchestrator / Chief of Staff (existing role — never duplicated) |
| Team reporting | Team Reporter (read-only service, not an agent) |
| Approval authority | Founder (existing approval/evidence system remains the foundation) |
| Persistence | SQLite + project workspace |
| Backend / Frontend | Fastify + TypeScript / React + Vite + Zustand |

## Modules (summary)

1. **Agent Workforce** — seven agents; each has Identity, Skill Pack,
   Tool Permissions, Context, Output Contract, Evaluation, Usage Policy.
   Skills are versioned packages (`skills/agents/<id>/manifest.json` +
   instructions + workflows + templates + evaluations). A skill may
   *require* tools but can never *grant* them — effective tools =
   skill requirements ∩ Founder-approved capabilities.
2. **Hybrid Agent Chat** — direct agent conversations (persistent,
   convertible to tasks) + Chief-of-Staff objective mode (existing
   decompose/approval flow).
3. **Team Chat & Team Reporter** — shared room fed by events, handoffs,
   and aggregated plain-language summaries (Vietnamese by default for
   report text); no expensive per-event summarization.
4. **Agent Handoffs** — auditable transfer records: sender, receiver,
   task, objective, findings, artifacts, evidence, open questions,
   acceptance criteria, next action.
5. **Mixed Provider Routing** — reasoning provider for
   analysis/chat/planning; execution providers for code: Devin Cloud /
   Orca Local / Demo. Routing chosen by task requirements, never silently
   dual-run. Billed Devin sessions need explicit confirmation.
6. **Professional Workspace** — Command Center / Team Chat / AI Team /
   Tasks / Workspace / Evidence / Usage / Activity / My Decisions; three
   panels (nav+lists | work surface | inspector). Reuse Orca worktrees +
   terminals; do not rebuild an IDE.
7. **Usage & Budget Center** — ledger by project/agent/conversation/
   task/provider/session; actual vs estimated vs unavailable must be
   distinguished; per-agent/task limits, max active Devin sessions,
   expense confirmation, alerts.
8. **Founder Governance** — approval required for billable sessions,
   high-impact tasks, sensitive permissions, repo changes, release
   decisions. Agents never self-approve.

## Database additions (phase order)

`skills`, `agent_skill_assignments`, `conversations`, `messages`,
`agent_handoffs`, `usage_records`, `budget_policies`; extend
`execution_sessions` with provider type / remote session id / run id /
worktree ref (run_id + worktree_id landed in migration v7).

## Non-goals (kept verbatim from the blueprint)

- No Devin session per casual chat message; no second Chief of Staff;
  skills never self-grant permissions; no VS Code replacement; don't
  reimplement Orca's terminal/worktree management; AI claims are never
  verified facts by themselves; agents never approve their own work;
  never hide uncertain/unavailable usage metrics; no replacing existing
  workflow/task modules without evidence.

## Phase map

- **Phase 0 ✅** — Baseline & integration hardening: real Orca CLI
  contract verified (run → task → worker-start → worker-show/read →
  worker-stop/abandon/release), envelope unwrap, idempotent
  `--retry-request`, honest stop semantics, `SHOS_EXEC_*` env names,
  demo default backend.
- **Phase 1** — Agent Skill Architecture (registry, manifests, resolver).
- **Phase 2** — Agent Chat (conversations, messages, task conversion).
- **Phase 3** — Team Chat, Team Reporter, Handoffs.
- **Phase 4** — Devin adapter + Usage ledger + budget guards.
- **Phase 5** — Professional Workspace (3-panel, diff viewer, inspector).
- **Phase 6** — Integration & regression.
