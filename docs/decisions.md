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
