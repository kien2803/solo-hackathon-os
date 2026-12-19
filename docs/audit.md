# Phase A — Repository Audit

Date: 2026-12-19. Scope: reference repo `Agent Engineering Academy`
(`C:\Users\ASUSZenbook\orca\projects\Agent Engineering Academy`) and the
requirements in the Solo Hackathon OS master prompt.

## Reference repo: Agent Engineering Academy

**What it is:** Vite + React 18 + TypeScript SPA. Single-user learning
platform, no backend — all state in `localStorage` via zustand/persist.
59 vitest engine tests. `tsc -b && vite build` clean at HEAD (`034e3b7`).

### Reusable patterns identified

| Academy component | SH-OS counterpart | Reuse form |
|---|---|---|
| `src/engine/project.ts` — Agent Harness components (Input Handler, Agent Loop, State, Tool Registry, Tool Executor, LLM Client, Verification Engine, Logger) | Agent Execution Engine | **Concept/interface** — same component decomposition, re-implemented in TS server runtime |
| `src/engine/tutor.ts` — `TutorProvider` + `DemoTutor` | `LLMProvider` + `DemoProvider` | **Pattern** — provider abstraction with explicit `isDemo` flag, never fake a real call |
| `src/engine/cli.ts` — VirtualShell (VFS, path-boundary enforcement, command allowlist, criteria evaluator) | Tool Executor + Workspace Manager | **Pattern** — workspace-rooted path resolution, `..` blocked, allowlist over arbitrary exec, verify-by-state not by claim |
| Mastery derived from evidence (`progress.ts`) | Orchestrator verification | **Principle** — completion derived from real artifacts, never from a claimed success message |
| Plain-CSS dark UI, zustand stores, vitest | Frontend conventions | **Style** — same stack, same conventions |

### What is NOT reused

No Academy source files are copied. Academy is a browser-only learning
app; SH-OS is a client/server system with real persistence and an agent
runtime. Interfaces are re-designed for the new domain.

## Gap analysis vs master prompt

Everything is greenfield. Nothing exists yet: no backend, no persistence
layer, no agent runtime, no orchestrator, no command-center UI.

## Technical constraints observed

- Windows dev environment → avoid native modules where possible.
  `node:sqlite` (`DatabaseSync`) is stable in Node ≥24 and verified
  working on the installed Node v26.7.0 → chosen over better-sqlite3.
- Node v26.7.0 / npm 12.0.2 available.
- No API keys configured → Demo Mode required from day one.
