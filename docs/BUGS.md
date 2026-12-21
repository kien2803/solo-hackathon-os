# Bug log — repo review 2026-12-21

Source: full read-through of `packages/shared`, `apps/server`, `apps/web`.
All findings below were fixed on 2026-12-21 (82 tests green — 21 shared +
61 server — typecheck + build clean, `npm audit` → 0).

## Fixed

- **B1 — Agent "Pause" is now real.** `AgentRunner.execute` rejects runs
  for paused agents (`AGENT_PAUSED` 409); `findReadyTask` accepts an
  `isAgentUnavailable` predicate — `run-next` passes paused agents, so the
  409 message says why; `deriveNextAction` forwards it and the Dashboard
  feeds `status === 'paused'`. Covered by `engine.test.ts` pause-gate test.
- **B2 — Agent cards no longer lie about Demo Mode.** `AgentsPage` badges
  the *provider* state (`provider.demo` → DEMO MODE, else model/name)
  instead of the unused per-agent `agent.model`.
- **B3 — Artifact create can't wipe files.** `ArtifactManager.create`
  normalizes the path, then refuses (`CONTENT_REQUIRED` 400) when the
  target file exists on disk and no `content` was supplied.
- **B4 — Artifact paths normalized.** `normalizeRelPath` in
  `workspace/workspace.ts` produces the canonical key (POSIX separators,
  `.`/`..` folded, NUL rejected, escape → `PATH_ESCAPE`); used by
  `resolve()`, `ArtifactManager.create` and the `artifact.write` tool's
  registry lookup.
- **B5 — Upstream error detail stays server-side.** `OpenAiProvider`
  logs the raw HTTP body via `console.error` and throws a generic
  `HTTP <status>`; `AgentRunner` additionally wraps *any* provider
  failure into a generic message before it reaches `agent_runs.error`,
  events, traces or the UI.
- **B6 — Minor fixes.** `/file` missing `path` → 400 `BAD_INPUT`;
  `tasks.update` trims and rejects whitespace titles; `setCurrentTask`
  clears `current_task_id` without clobbering a manual `paused`/`error`
  status; `buildRunContext` tolerates dangling dep ids (`missing`);
  engine post-run bookkeeping wrapped so a failure there can't leave a
  task `in_progress` / run `running` forever (best-effort `failed`
  fallback).
- **B7 — Dependencies upgraded.** `react-router-dom` 6.28 → 7.18.8,
  `vite` 5 → 8.4.4, `@vitejs/plugin-react` → 6.3.1, `vitest` 2 → 5.1.2.
  `npm audit` clean.
- **B8 — `engines.node >= 22.5`** declared in root and `@shos/server`
  manifests (covers `node:sqlite`).

## Known limitation (not a bug — already on the M8 list)

`POST /api/projects/:id/run-next` and `POST /api/tasks/:id/run` await the
whole agent run (up to ~120 s incl. provider timeout) inside the HTTP
request, and return 202 while actually being synchronous. Fine for
localhost; needs async run execution + polling for hardening.
