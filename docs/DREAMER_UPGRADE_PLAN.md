# Dreamer Operating Team — Upgrade Specification

## 1. Product direction

Turn Solo Hackathon OS from a generic solo software-development command center into a **Dreamer Product Execution OS**. Its job is to help one human lead move from an industry problem to a defensible product proposal, a scoped MVP, evidence, and a convincing demo.

It is not a platform whose first goal is autonomous agents coding everything. The current runtime exposes only three safe tools: list workspace files, read workspace files, and write registered artifacts. There is no source-code editing, shell, browser, or test-execution tool. The Builder Agent must therefore be honest: in the current implementation it can create implementation specs, tickets, and coding prompts; it cannot claim to have changed or tested source code. A later, explicitly permissioned code-editing integration can expand this boundary.

## 2. Agent roster

Preserve current database IDs wherever possible so historical tasks and runs remain readable.

| Current ID | Display name | Responsibility | Primary artifact |
|---|---|---|---|
| `orchestrator` | Orchestrator / Chief of Staff | Breaks the approved goal into tasks, tracks dependencies, surfaces decisions, reports progress | `reports/progress-report.md` |
| `research` | Product Strategist | Defines users, pain, current workflow, alternatives, willingness-to-pay hypotheses, validation plan | `research/problem-brief.md` |
| `innovator` | Innovation Researcher | Explores solution concepts, meaningful differentiation, AI necessity, organizer API fit, risks | `innovation/solution-concept.md` |
| `architect` | Solution Architect | Defines system boundaries, components, data flow, API contracts, evaluation, privacy, failure handling | `architecture/solution-architecture.md` |
| `builder` | MVP Builder | Turns approved design into an MVP backlog, acceptance criteria, build sequence, and coding-agent prompts | `implementation/mvp-build-plan.md` |
| `evaluator` | Critic / Jury Reviewer | Challenges assumptions, tests the proposal against the competition rubric, checks evidence and demo quality | `testing/jury-review.md` |
| `debugger` | Debugger | On-demand root-cause analysis of actual failures with reproducible evidence | `testing/failure-analysis.md` |

`research` and `evaluator` are deliberately retained as IDs for compatibility. Update their display names and prompt content, not their database IDs. Add `innovator` for new databases and add it through a migration for existing databases.

## 3. Workflow

### Stage A — Discover the problem

**Owner:** Product Strategist (`research`)

Required output:
- One narrowly defined user segment.
- The user's current workflow and painful step.
- Frequency, severity, and consequence of the problem.
- Existing alternatives and why they are insufficient.
- Evidence table separating verified facts, interview evidence, assumptions, and unknowns.
- A low-cost validation plan with specific questions and success signals.

Exit gate: the Human Lead approves the problem brief. A broad industry label is not a validated problem.

### Stage B — Select the product thesis

**Owner:** Innovation Researcher (`innovator`)

Required output:
- At least three solution directions before recommending one.
- A comparison of user value, feasibility, novelty, risks, and demo clarity.
- Why AI is necessary, what it does, and where deterministic software is better.
- Mapping from the organizer's permitted APIs/models to concrete product functions. Do not assume an API exists unless it is in the supplied catalog.
- Competitor/alternative comparison with sources or explicitly labelled unknowns.
- A clear differentiation statement and a testable demo scenario.

Exit gate: Human Lead chooses one direction. The agent must not silently combine every idea into a bloated product.

### Stage C — Design the smallest credible system

**Owner:** Solution Architect (`architect`)

Required output:
- User journey and system context diagram (Mermaid is acceptable).
- Components and responsibilities.
- Data flow and API contracts.
- Model/API selection rationale and fallback behavior.
- Data privacy, security, abuse, and failure considerations.
- What is in the MVP, explicitly out of scope, and deferred.
- Risks and architecture decisions requiring human approval.

Exit gate: architecture and scope approved by Human Lead.

### Stage D — Make the MVP buildable

**Owner:** MVP Builder (`builder`)

Required output:
- Vertical-slice implementation sequence, not a list of unrelated features.
- Task breakdown with dependencies and acceptance criteria.
- Data/API contract examples and sample payloads where known.
- A coding-agent prompt per implementation slice.
- Test cases and demo seed data.
- A list of items that require manual integration or credentials.

Important current limitation: until a code-editing tool is implemented and enabled, the Builder produces plans and prompts only. It must never report code as implemented or tests as passed based on a plan.

Exit gate: Human Lead accepts the MVP backlog and executes it with the chosen coding environment.

### Stage E — Critique and jury simulation

**Owner:** Critic / Jury Reviewer (`evaluator`)

Review every deliverable against:
- Problem fit and user clarity.
- Value and credible adoption path.
- Meaningful innovation/differentiation.
- AI method fit and demonstrated effectiveness.
- Architecture, data handling, and scalability.
- Feasibility, risks, and MVP completeness.
- Evidence quality and demo reliability.

The Critic must provide a score, evidence for each score, the three largest weaknesses, and the smallest changes that improve the result. It should argue against the proposal rather than praise it by default.

Exit gate: Human Lead approves, requests changes, or rejects. A failed criterion creates a specific revision task.

### Stage F — Debug and prepare the pitch

**Owner:** Debugger on demand; Orchestrator coordinates.

Debugger follows Observe → Reproduce → Diagnose → Hypothesize → Verify → Retest. Pitch preparation should include a concise story: user/problem → current pain → product workflow → AI contribution → measured result → differentiation → feasibility/next step.

## 4. Recommended project workspace

```text
project/
  overview.md
  goals.md
  requirements.md
  constraints.md
research/
  problem-brief.md
  competitor-landscape.md
  validation-plan.md
innovation/
  solution-concept.md
  api-fit-matrix.md
  differentiation.md
product/
  user-journey.md
  product-requirements.md
architecture/
  solution-architecture.md
  data-flow.mmd
  adr/
implementation/
  mvp-build-plan.md
  tickets/
  reports/
testing/
  test-plan.md
  jury-review.md
  evaluation-reports/
  failure-analysis.md
pitch/
  narrative.md
  demo-script.md
  q-and-a.md
submission/
  checklist.md
logs/
  agent-traces/
reports/
  progress-report.md
  decision-log.md
```

## 5. Implementation milestones

### M5 — Dreamer workflow foundation

- Add the `innovator` role while retaining historical IDs.
- Rework `research` as Product Strategist and `evaluator` as Critic / Jury Reviewer.
- Add Dreamer-specific role prompts and artifact paths.
- Add a `POST /api/projects/:id/dreamer-kickoff` endpoint that creates the initial dependency-aware workflow.
- Make kickoff idempotent: repeating it must return the existing workflow instead of creating duplicate task chains.
- Each task must have meaningful acceptance criteria and a mandated output artifact.
- Keep every stage behind the existing task review and human approval gate.

Suggested initial task chain:

1. Product Strategist — problem brief.
2. Innovation Researcher — solution concept and API fit.
3. Architect — solution architecture.
4. MVP Builder — MVP build plan and coding prompts.
5. Critic — jury review of the prior artifacts.

For downstream tasks to receive all relevant upstream artifacts, either include all ancestor task IDs as dependencies (while retaining the dependency gate), or update the run-context builder to collect transitive ancestors. Do not accidentally pass only the immediately preceding artifact to the final Critic.

### M6 — Orchestrator and progress view

- The Orchestrator proposes a task graph; it does not directly mark tasks complete.
- Validate proposed agent IDs, dependencies, acceptance criteria, task count, and dependency cycles before creating anything.
- Present the proposed plan for human approval before task creation.
- Add a “Run next ready task” helper that runs at most one task per request, respects dependencies, and never bypasses approvals.
- Generate a progress report from real tasks, approvals, artifacts, and runs. Label blocked work and unknowns honestly.

### M7 — Evidence and submission readiness

- Keep an evidence register for claims, customer observations, benchmark results, and demo assertions.
- Add proposal completeness checks and a rubric-based readiness report.
- Add a demo checklist and fallback plan.
- Add bilingual submission artifact checklist if required by the event.

### M8 — Production hardening (only after the workflow proves useful)

- Improve provider configuration, request observability, rate limits, and error UX.
- Consider code-editing integration only with explicit scoped permissions, diffs, tests, and human approval.
- Do not add shell access as a shortcut.

## 6. API design suggestion

```http
POST /api/projects/:id/dreamer-kickoff
Content-Type: application/json
{ "goal": "..." }
```

Response: created or existing task list with IDs, assigned role, dependencies, acceptance criteria, and artifact target paths.

Optional later endpoint:

```http
POST /api/projects/:id/run-next
```

It should select one pending task whose dependencies are all completed, verify its assigned agent is available, and execute only that task. Return a clear `NO_READY_TASK` response when the human approval gate or missing prerequisites block progress.

## 7. Safety and correctness invariants

- Human Lead owns product direction and final approval.
- No claim of customer validation without source evidence.
- No invented VNPT API/model capabilities; use the actual organizer catalog.
- No fabricated competitors, metrics, or benchmark results.
- Demo Mode outputs remain clearly marked synthetic.
- No autonomous shell, arbitrary code execution, or unrestricted file access.
- Every important state mutation is event-logged.
- Only the Approval Manager may complete a reviewed task.
- Agent run bounds and workspace path boundaries remain enforced.

## 8. Definition of done

M5 is complete only when a fresh project can be kicked off once, creates the five Dreamer tasks with correct roles/dependencies/criteria, each agent writes its actual artifact in the correct location using a configured real provider, downstream agents receive upstream context, duplicate kickoff is prevented, review approvals gate every transition, and tests cover both successful and rejected paths.
