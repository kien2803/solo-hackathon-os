import type { FastifyInstance } from 'fastify';
import type { AgentTask } from '@shos/shared';
import { findReadyTask } from '@shos/shared';
import { DomainError } from '../domain/errors.js';
import type { Services } from '../services.js';
import { buildDecomposeMessages, parsePlanProposal } from '../runtime/plan.js';
import { meteredGenerate } from '../usage/metered.js';
import { buildProgressReport } from '../domain/progress.js';
import { buildReadiness } from '../domain/readiness.js';

// M5 Dreamer workflow — the deterministic kickoff chain. `marker` is stored
// inside each task description so a repeated kickoff can return the existing
// workflow instead of duplicating it (titles are not the identity).
const DREAMER_STAGES: {
  key: string; agent: string; title: string; deliverable: string;
  brief: string; acceptanceCriteria: string[];
}[] = [
  {
    key: 'problem-brief', agent: 'research', title: 'Stage A — Problem brief',
    deliverable: 'research/problem-brief.md',
    brief: 'Discover and narrowly define the problem. A broad industry label is not a validated problem.',
    acceptanceCriteria: [
      'research/problem-brief.md exists and follows templates/problem-brief.md',
      'one narrowly defined user segment with its current workflow and painful step',
      'evidence register separates verified facts, observations, assumptions, unknowns',
      'validation plan with specific questions and success signals',
    ],
  },
  {
    key: 'solution-concept', agent: 'innovator', title: 'Stage B — Solution concept',
    deliverable: 'innovation/solution-concept.md',
    brief: 'Turn the approved problem into a differentiated, feasible product thesis. Do not merge every idea into a bloated product.',
    acceptanceCriteria: [
      'innovation/solution-concept.md exists and follows templates/solution-concept.md',
      'at least three concepts compared; one recommended, others rejected with reasons',
      'AI-vs-deterministic split stated; organizer API fit table uses only verified capabilities',
      'differentiation claim plus a testable demo scenario',
    ],
  },
  {
    key: 'architecture', agent: 'architect', title: 'Stage C — Solution architecture',
    deliverable: 'architecture/solution-architecture.md',
    brief: 'Design the smallest credible system that demonstrates the chosen thesis.',
    acceptanceCriteria: [
      'architecture/solution-architecture.md exists',
      'components, data flow, and API contracts defined (inferred schemas labelled proposed)',
      'privacy, security, failure and fallback behavior addressed',
      'explicit MVP scope, non-goals, and decisions needing human approval',
    ],
  },
  {
    key: 'mvp-plan', agent: 'builder', title: 'Stage D — MVP build plan',
    deliverable: 'implementation/mvp-build-plan.md',
    brief: 'Make the MVP buildable: vertical slices, coding-agent prompts, test cases. No code-editing tool exists — plans and prompts only.',
    acceptanceCriteria: [
      'implementation/mvp-build-plan.md exists and follows templates/mvp-build-plan.md',
      'ordered vertical-slice sequence with dependencies and acceptance criteria',
      'a self-contained coding-agent prompt per slice',
      'test cases, demo seed data, and required credentials listed',
    ],
  },
  {
    key: 'jury-review', agent: 'evaluator', title: 'Stage E — Jury review',
    deliverable: 'testing/jury-review.md',
    brief: 'Review all prior deliverables against the competition rubric as a skeptical juror. Argue against the proposal, do not praise by default.',
    acceptanceCriteria: [
      'testing/jury-review.md exists and follows templates/jury-review.md',
      'every criterion scored 1–5 with evidence',
      'top three weaknesses plus prioritized must-fix/should-fix/defer list',
      'unsupported claims and missing evidence explicitly listed',
    ],
  },
];

export function registerWorkflowRoutes(app: FastifyInstance, s: Services): void {
  // M3: scaffold the Research → Architect → Builder task chain for a goal.
  app.post('/api/projects/:id/scaffold', {
    schema: {
      body: {
        type: 'object',
        properties: { goal: { type: 'string' } },
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    const projectId = (req.params as { id: string }).id;
    const project = s.projects.get(projectId); // 404 if missing
    const goal = (req.body as { goal?: string } | null)?.goal?.trim() || project.goal || 'project goal';
    const actor = 'human';

    const research = s.tasks.create({
      projectId,
      title: `Research: ${goal}`,
      description: 'Extract requirements, constraints, risks; produce research/problem-brief.md.',
      assignedAgent: 'research', priority: 'high',
      acceptanceCriteria: ['research/problem-brief.md exists with labelled assumptions'],
    }, actor);
    const architect = s.tasks.create({
      projectId,
      title: `Plan: ${goal}`,
      description: 'Read the problem brief; produce architecture/solution-architecture.md.',
      assignedAgent: 'architect', priority: 'high', dependencies: [research.id],
      acceptanceCriteria: ['architecture/solution-architecture.md exists'],
    }, actor);
    const builder = s.tasks.create({
      projectId,
      title: `Implement: ${goal}`,
      description: 'Follow the approved plan; produce implementation/mvp-build-plan.md with slices and coding prompts.',
      assignedAgent: 'builder', priority: 'high', dependencies: [architect.id],
      acceptanceCriteria: ['implementation/mvp-build-plan.md exists'],
    }, actor);

    s.events.append(projectId, 'pipeline.scaffolded', actor,
      `Pipeline scaffolded for goal "${goal}"`, { data: { tasks: [research.id, architect.id, builder.id] } });
    reply.code(201);
    return [research, architect, builder];
  });

  // M5: kick off the Dreamer workflow — five stage tasks with cumulative
  // ancestor dependencies so every downstream agent receives all upstream
  // artifacts in its run context. Idempotent: a repeated kickoff returns the
  // existing workflow (matched on the stable [dreamer:*] description marker).
  app.post('/api/projects/:id/dreamer-kickoff', {
    schema: {
      body: {
        type: 'object',
        properties: { goal: { type: 'string' } },
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    const projectId = (req.params as { id: string }).id;
    const project = s.projects.get(projectId); // 404 if missing
    const existing = s.tasks.list(projectId)
      .filter(t => t.description.includes('[dreamer:'));
    if (existing.length > 0) return { created: false, tasks: existing };

    const goal = (req.body as { goal?: string } | null)?.goal?.trim()
      || project.goal || 'the approved hackathon goal';
    const actor = 'human';
    const tasks: AgentTask[] = [];
    for (const stage of DREAMER_STAGES) {
      // Every ancestor is a direct dependency: the gate requires all of them
      // completed, and the context builder inlines each one's artifacts.
      tasks.push(await s.tasks.create({
        projectId,
        title: stage.title,
        description:
          `${stage.brief}\n\nGoal: ${goal}\n` +
          `Deliverable: ${stage.deliverable}\n\n[dreamer:${stage.key}]`,
        assignedAgent: stage.agent,
        priority: 'high',
        dependencies: tasks.map(t => t.id),
        acceptanceCriteria: stage.acceptanceCriteria,
      }, actor));
    }
    s.events.append(projectId, 'dreamer.kickoff', actor,
      `Dreamer workflow started for goal "${goal}" — ${DREAMER_STAGES.length} stages`,
      { data: { tasks: tasks.map(t => t.id) } });
    reply.code(201);
    return { created: true, tasks };
  });

  // M5.1: run at most one pending task whose dependencies are all completed.
  // One task per request; never bypasses the review/approval gate.
  app.post('/api/projects/:id/run-next', async (req, reply) => {
    const projectId = (req.params as { id: string }).id;
    s.projects.get(projectId); // 404 if missing
    // findReadyTask is the shared eligibility rule — the UI computes the
    // same predicate to decide whether to offer "Run next task". Paused
    // agents are unavailable: their tasks don't count as ready.
    const paused = new Set(
      s.agents.list().filter(a => a.status === 'paused').map(a => a.id),
    );
    const tasks = s.tasks.list(projectId);
    const ready = findReadyTask(tasks, id => paused.has(id));
    if (!ready) {
      throw new DomainError(
        'NO_READY_TASK',
        findReadyTask(tasks) && paused.size > 0
          ? 'a task is ready but its agent is paused — resume the agent to continue'
          : 'no pending agent task has all dependencies completed — approve the current review or check the board',
        409,
      );
    }
    const b = ((req as { body?: unknown }).body ?? {}) as {
      engine?: string; confirmed?: boolean; repoId?: string;
    };
    reply.code(202);
    return s.runner.runTask(ready.id, 'human', {
      engine: b.engine, confirmed: b.confirmed, repoId: b.repoId,
    });
  });

  // M6: the Orchestrator proposes a task graph for a goal. The proposal is
  // validated (agent ids, dependency indices, criteria, bounds) and stored
  // as a plan_proposal approval — NO tasks exist until a human approves.
  app.post('/api/projects/:id/decompose', {
    schema: {
      body: {
        type: 'object',
        properties: { goal: { type: 'string' } },
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    const projectId = (req.params as { id: string }).id;
    const project = s.projects.get(projectId); // 404 if missing
    const goal = (req.body as { goal?: string } | null)?.goal?.trim() || project.goal;
    if (!goal) throw new DomainError('BAD_INPUT', 'a goal is required to decompose');

    const agents = s.agents.list();
    // Phase 8: decompose is a real provider call — it goes through the
    // metered path (budget check + reservation + ledger reconcile) like
    // every other LLM call, attributed to the Orchestrator.
    const resp = await meteredGenerate(
      { provider: s.provider, usage: s.usage, budget: s.budget },
      { projectId, agentId: 'agent:orchestrator' },
      // Founder kicked this off from the UI — interactive; a task plan is
      // bounded JSON, never needs an open-ended completion.
      { messages: buildDecomposeMessages(project, goal, agents, {
        // The planner sees what's already done/in-flight so it extends the
        // work instead of re-proposing it.
        tasks: s.tasks.list(projectId),
        artifacts: s.artifacts.list(projectId),
      }), maxTokens: 1500, priority: 'interactive' },
    );
    const proposal = parsePlanProposal(resp.content, agents, goal);
    const approval = s.approvals.requestPlanProposal(
      projectId, goal, proposal.tasks, 'agent:orchestrator', s.provider.isDemo,
    );
    reply.code(201);
    return { approval, plan: proposal };
  });

  // R4: autonomous operations — the advisor scans live state and reports
  // anomalies + idle-but-ready work. GET is a pure read; POST broadcasts
  // the findings to the team board in the orchestrator's voice. Neither
  // executes anything — the Founder still takes every action.
  app.get('/api/projects/:id/advisories', async req =>
    ({ advisories: s.advisor.scan((req.params as { id: string }).id) }));

  app.post('/api/projects/:id/advisories/broadcast', async req =>
    s.advisor.broadcast((req.params as { id: string }).id));

  // M6: deterministic progress report — computed from real tasks,
  // approvals, artifacts and runs, then written/versioned as the
  // Orchestrator's mandated artifact reports/progress-report.md.
  app.post('/api/projects/:id/progress-report', async (req, reply) => {
    const projectId = (req.params as { id: string }).id;
    const project = s.projects.get(projectId); // 404 if missing
    const report = buildProgressReport({
      project,
      tasks: s.tasks.list(projectId),
      approvals: s.approvals.list(projectId),
      artifacts: s.artifacts.list(projectId),
      runs: s.runs.listForProject(projectId),
      evidence: s.evidence.list(projectId),
      demo: s.provider.isDemo,
    });
    const existing = s.artifacts.list(projectId)
      .find(a => a.path === 'reports/progress-report.md');
    const artifact = existing
      ? s.artifacts.updateContent(existing.id, report, 'agent:orchestrator', 'progress update')
      : s.artifacts.create(
          { projectId, path: 'reports/progress-report.md', name: 'Progress Report', content: report },
          'agent:orchestrator',
        );
    reply.code(201);
    return { artifact, report };
  });

  // M7: rubric-based submission readiness + demo checklist/fallback plan —
  // deterministic over live state; every check cites real entity ids and
  // every claim in the report traces to an evidence record or is labelled.
  app.post('/api/projects/:id/readiness-report', async (req, reply) => {
    const projectId = (req.params as { id: string }).id;
    const project = s.projects.get(projectId); // 404 if missing
    const result = buildReadiness({
      project,
      tasks: s.tasks.list(projectId),
      artifacts: s.artifacts.list(projectId),
      approvals: s.approvals.list(projectId),
      evidence: s.evidence.list(projectId),
      demo: s.provider.isDemo,
    });
    const upsert = (path: string, name: string, content: string) => {
      const existing = s.artifacts.list(projectId).find(a => a.path === path);
      return existing
        ? s.artifacts.updateContent(existing.id, content, 'agent:orchestrator', 'readiness update')
        : s.artifacts.create(
            { projectId, path, name, content }, 'agent:orchestrator',
          );
    };
    const report = upsert('submission/readiness-report.md', 'Readiness Report', result.report);
    const checklist = upsert('submission/demo-checklist.md', 'Demo Checklist & Fallback Plan', result.checklist);
    s.events.append(projectId, 'readiness.reported', 'agent:orchestrator',
      `Readiness report generated — verdict ${result.verdict}`,
      { data: { verdict: result.verdict, checks: result.checks.map(c => `${c.id}:${c.status}`) } });
    reply.code(201);
    return { verdict: result.verdict, checks: result.checks, report, checklist };
  });
}
