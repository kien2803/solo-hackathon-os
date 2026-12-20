# Solo Hackathon OS — UX V1

## Product goal

Make the existing Dreamer workflow understandable to a solo founder without requiring them to understand the internal agent runtime, task state machine, or orchestration API.

The interface should answer three questions at all times:

1. What is the project trying to achieve?
2. What is the next useful action?
3. Is the AI team waiting for me to decide something?

## UX changes in this slice

### 1. Overview becomes the starting point

- Replace the raw dashboard with a clear project overview.
- Put one context-aware primary action at the top: start the guided workflow, run the next eligible task, review pending decisions, inspect failures, or check submission readiness.
- Show the five Dreamer stages in plain language and their actual task state.
- Surface pending approvals and failures before secondary project telemetry.
- Keep progress, files, and recent activity available but visually secondary.

### 2. Tasks page has one obvious path

- Make `Start guided workflow` the first-time action.
- Keep `Run next task` visible as the main continuation action.
- Move plan decomposition, legacy scaffold, progress report and readiness checks into `More actions`.
- Rename task columns in plain language: To do, In progress, Review, Blocked, Needs attention, Done.
- Explain the review gate in one sentence; avoid making users infer the workflow from button names.

### 3. Navigation speaks in user language

- Dashboard → Overview
- Task Board → Tasks
- Agent Team → AI Team
- Workspace → Files
- Approvals → My Decisions

Keep Evidence and Activity as supporting sections.

### 4. Project creation asks for useful context

- Require a project name and a one-sentence goal.
- Explain what a useful goal looks like and keep extra context optional.
- Provide a clear empty-state sequence before the first project exists.

### 5. Responsive and accessible controls

- Add a narrow-screen layout for navigation, overview cards, task columns and file browser.
- Add keyboard focus treatment for interactive cards and controls.
- Use explicit labels and accessible dialog attributes.

## Non-goals

- Do not introduce new agent capabilities or autonomous code execution.
- Do not remove the human approval gate.
- Do not hide Demo Mode or make synthetic output look like real work.
- Do not add multi-agent settings, prompt editors, or advanced configuration to the primary flow.

## Acceptance criteria

- A new user can create a project with a goal and discover the first action without reading documentation.
- On the Overview page, exactly one primary next action is presented based on current project state.
- Pending approvals and failed tasks take precedence over launching more agent work.
- A user can launch the guided workflow and run the next eligible task without navigating through advanced controls.
- Advanced actions remain available but are not presented as equally important buttons.
- Navigation labels are plain language and mobile layouts do not require horizontal scrolling for the sidebar or page header.
- Existing project data, task statuses, API contracts and approval rules remain unchanged.

## Manual verification checklist

1. Empty state: create a project, confirm name and goal validation, and confirm Overview appears.
2. New project: confirm `Start Dreamer workflow` creates five stages and displays them.
3. Demo mode: confirm the existing Demo Mode warning remains visible on Tasks and generated artifacts remain labelled synthetic.
4. Work flow: run one ready task, confirm Overview changes to `My Decisions`, approve/reject/request changes, then confirm the next stage becomes available only when dependencies permit it.
5. Failure: confirm a failed task takes the primary action slot and can be inspected from Tasks.
6. Completion: complete all tasks and confirm readiness report becomes the primary action.
7. Narrow screen: test 390px and 768px widths; verify navigation, task controls and workspace layout.
8. Regression: `npm test`, `npm run typecheck`, and `npm run build`.
