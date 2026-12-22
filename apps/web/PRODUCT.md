# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One user: the solo founder themselves (confirmed — personal tool, not
shared). A technical manager who supervises an AI team for hackathon /
small product work; wants the vocabulary of a manager (plain language,
real domain terms available on demand), not an operator's console.

## Product Purpose

One local app that runs a guided AI workforce: define a goal → the
Dreamer team works a five-stage chain (research → concept →
architecture → build plan → jury review) → the founder approves each
stage → real execution sessions (Devin, billed ACU) or local agents do
the work → deliverables land as real files/PRs. Success = the founder
reaches a reviewed, buildable proposal without touching an IDE.

## Positioning

A control plane for agent runtimes that a non-specialist can operate:
approval-gated task lifecycle, real external sessions (Devin API /
local agents via Orca), auditable event log, budget guardrails (ACU),
and honest labeling of demo vs. real output — rather than a chat
wrapper or a task board pretending work happened.

## Operating Context

Local-first desktop tool, single user, no auth. Runs on Windows as one
process (API + built SPA on :3210); pairs with Ollama for free local
LLM and Devin cloud for paid execution. The founder checks in between
sessions: reviews deliverables, approves stages, watches the team room,
runs the produced app via the preview pane.

## Capabilities and Constraints

- Guided five-stage Dreamer workflow with human approval between stages.
- Execution backends: devin (billed, confirmation-gated), orca, demo.
- LLM surfaces: OpenAI-compatible provider or honest Demo Mode.
- Team room as group messenger; agents discuss topics with each other.
- App preview: spawns the project's dev server, iframed in the app.
- Budget/usage ledger (ACU, tokens); repo registry per backend kind.
- Bilingual commitment: **English default, switchable to Vietnamese**
  (confirmed). Language choice is a product fact, not a visual one.
- Dark theme is the incumbent look (evidence, not a commitment).

## Brand Commitments

Name: "Solo Hackathon OS". Voice: manager-plain; technical mode may
surface raw domain terms (existing terminology toggle).

## Evidence on Hand

Real working system: FLOWOPS case study (16-task chain, 5 PRs on
GitHub), workspace files under data/workspaces/, docs/SETUP.md.

## Product Principles

1. Never fake progress — approval gates, real artifacts, labelled demo.
2. The founder manages, the team executes — plain language by default.
3. One window for everything — board, room, preview, settings.
4. Every consequential action is confirmable and auditable.
5. Local-first; paid capability (Devin) is opt-in and capped.
