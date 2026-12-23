import type { Agent, AgentTask, Artifact, Project } from '@shos/shared';
import { DomainError } from '../domain/errors.js';
import type { ChatMessage } from './providers/types.js';
import { systemPromptFor } from './prompts.js';
import { laneOf } from '../team/lanes.js';

// Orchestrator plan proposals — the agent proposes a task graph, the system
// validates it, and a human approves it before any task exists.
// Dependencies are expressed as indices into the proposed `tasks` array and
// must point to EARLIER entries — which makes cycles impossible by
// construction while keeping the format simple for the model to emit.

export interface ProposedTask {
  title: string;
  description: string;
  agent: string;
  dependencies: number[];
  acceptanceCriteria: string[];
  /** Why this task exists and why that agent — surfaced in the approval
   *  so the Founder reviews intent, not just structure. */
  rationale: string;
}

export interface PlanProposal {
  goal: string;
  tasks: ProposedTask[];
}

const MAX_PLAN_TASKS = 10;
const MAX_TITLE_CHARS = 200;
const MAX_RATIONALE_CHARS = 400;

const badPlan = (msg: string, details?: unknown) =>
  new DomainError('BAD_PLAN', `orchestrator proposal rejected: ${msg}`, 400, details);

/** Prompt asking the orchestrator for a JSON-only task graph. The planner
 *  sees the roster's lanes (not just ids), the tasks that already exist
 *  (so it doesn't re-propose finished work), and the artifacts on disk
 *  (so it plans AROUND prior output instead of overwriting blindly). */
export function buildDecomposeMessages(
  project: Project,
  goal: string,
  agents: Agent[],
  ctx: { tasks?: AgentTask[]; artifacts?: Artifact[] } = {},
): ChatMessage[] {
  const system = `${systemPromptFor('orchestrator')}

You must reply with ONLY a JSON object of this exact shape:
{
  "tasks": [
    {
      "title": "short imperative title",
      "description": "what to do and what to produce",
      "agent": "one of the listed agent ids",
      "dependencies": [0],
      "acceptanceCriteria": ["verifiable criterion"],
      "rationale": "why this task and why this agent — one sentence"
    }
  ]
}
- dependencies are indices into this tasks array and may only reference
  EARLIER entries (task 0 has none).
- Propose the smallest plan that reaches the goal — at most ${MAX_PLAN_TASKS} tasks.
- Route each task to the specialist whose lane fits it — never ask an
  agent to do another member's job; use "human" for work only the Human
  Lead can do (credentials, approvals, manual research).
- Every task gets at least one concrete, checkable acceptance criterion.
- Do NOT propose work that already exists in existingTasks — build on it
  (or note the gap) instead of duplicating it.
- Order tasks so information flows: research before concepts, concepts
  before architecture, architecture before build plans, everything before
  evaluation.
- No markdown fences, no commentary — JSON only.`;
  const user = JSON.stringify({
    kind: 'decompose',
    goal,
    project: { id: project.id, name: project.name },
    // `agents` stays a plain id array (the demo provider + older prompts
    // parse it); `roster` adds name + lane for real planners.
    agents: agents.map(a => a.id),
    roster: agents.map(a => ({ id: a.id, name: a.name, lane: laneOf(a.id) })),
    existingTasks: (ctx.tasks ?? []).map(t => ({
      title: t.title, agent: t.assignedAgent, status: t.status,
    })),
    artifacts: (ctx.artifacts ?? []).map(a => a.path),
  });
  return [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];
}

/** Extract and validate a task graph from raw provider output. */
export function parsePlanProposal(content: string, agents: Agent[], goal: string): PlanProposal {
  const start = content.indexOf('{');
  const end = content.lastIndexOf('}');
  if (start < 0 || end <= start) throw badPlan('response contains no JSON object');
  let parsed: unknown;
  try {
    parsed = JSON.parse(content.slice(start, end + 1));
  } catch {
    throw badPlan('response JSON did not parse');
  }
  return validatePlan(parsed, agents, goal);
}

function validatePlan(raw: unknown, agents: Agent[], goal: string): PlanProposal {
  const known = new Set(agents.map(a => a.id));
  // The prompt tells the model to route human-only work to "human" — that
  // must validate, or a compliant model gets BAD_PLAN. Human-assigned
  // tasks can't be run by the engine; they wait for the Human Lead.
  known.add('human');
  const obj = raw as { tasks?: unknown };
  if (!obj || typeof obj !== 'object' || !Array.isArray(obj.tasks)) {
    throw badPlan('"tasks" array missing');
  }
  if (obj.tasks.length === 0) throw badPlan('plan is empty');
  if (obj.tasks.length > MAX_PLAN_TASKS) {
    throw badPlan(`plan has ${obj.tasks.length} tasks — max ${MAX_PLAN_TASKS}`);
  }
  const tasks = (obj.tasks as unknown[]).map((t, i): ProposedTask => {
    const p = t as Partial<ProposedTask>;
    if (!p || typeof p !== 'object') throw badPlan(`task ${i} is not an object`);
    if (typeof p.title !== 'string' || p.title.trim() === '') {
      throw badPlan(`task ${i} has no title`);
    }
    if (p.title.length > MAX_TITLE_CHARS) throw badPlan(`task ${i} title too long`);
    if (typeof p.agent !== 'string' || !known.has(p.agent)) {
      throw badPlan(`task ${i} "${p.title}" assigns unknown agent '${p.agent}'`);
    }
    if (!Array.isArray(p.dependencies) || !p.dependencies.every(Number.isInteger)) {
      throw badPlan(`task ${i} dependencies must be an array of indices`);
    }
    for (const d of p.dependencies) {
      if (d < 0 || d >= i) {
        throw badPlan(`task ${i} depends on ${d} — only earlier task indices are allowed`);
      }
    }
    if (!Array.isArray(p.acceptanceCriteria) || p.acceptanceCriteria.length === 0
      || !p.acceptanceCriteria.every(c => typeof c === 'string' && c.trim() !== '')) {
      throw badPlan(`task ${i} has no acceptance criteria`);
    }
    return {
      title: p.title.trim(),
      description: typeof p.description === 'string' ? p.description : '',
      agent: p.agent,
      dependencies: p.dependencies as number[],
      acceptanceCriteria: p.acceptanceCriteria as string[],
      // Optional — a terse model may omit it; never reject a valid plan
      // over an advisory field.
      rationale: typeof p.rationale === 'string'
        ? p.rationale.slice(0, MAX_RATIONALE_CHARS) : '',
    };
  });
  return { goal, tasks };
}
