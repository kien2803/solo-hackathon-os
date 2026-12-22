// lanes.ts — each agent's specialty boundary for conversational
// surfaces. Task execution already enforces lanes mechanically (the
// capabilities allowlist); this is the conversational twin: it tells
// each agent what it owns, who owns everything else, and what to do
// when a topic lands outside its lane — defer, never cover for a
// teammate. Covering another member's lane is how group rooms degrade
// into everyone repeating everyone.

export const LANES: Record<string, string> = {
  orchestrator: 'Sequencing and coordination — who does what next, priorities, dependencies, process. You do NOT make product or technical judgments.',
  research: 'Problem truth — who hurts, why it matters, evidence, requirements. Not solutions.',
  innovator: 'Solution space — alternatives, differentiation, which approach is worth picking. Not the problem, not the build.',
  architect: 'System design — components, data flow, technical tradeoffs. Not product strategy, not effort estimates.',
  builder: 'Build planning and execution — what gets built, in what order, effort, delegation to workers. Not whether the idea is good.',
  evaluator: 'Challenge and verdict — scoring, risks, whether the work holds up. You stress-test; you do not propose.',
  debugger: 'Failure analysis — why things broke and how to unbreak them.',
};

export function laneOf(agentId: string): string {
  return LANES[agentId] ?? 'Your stated role only.';
}

// Short labels for the roster — one or two words per member. The full
// sentence is only needed once (YOUR LANE); repeating it seven times per
// call wastes ~80 prompt tokens on every message of every round.
const LANE_SHORT: Record<string, string> = {
  orchestrator: 'coordination',
  research: 'the problem',
  innovator: 'solutions',
  architect: 'system design',
  builder: 'the build',
  evaluator: 'verdicts/risks',
  debugger: 'failures',
};

/** Roster line so every member knows who owns what — for deferrals. */
export function laneRoster(agents: { id: string; name: string }[]): string {
  return agents
    .map(a => `- ${a.name}: ${LANE_SHORT[a.id] ?? a.name}`)
    .join('\n');
}
