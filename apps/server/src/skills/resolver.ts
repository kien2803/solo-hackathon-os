import type { Agent } from '@shos/shared';
import type { ResolvedSkillSet } from '@shos/shared';
import { capabilityForTool, allToolNames } from '../runtime/tools.js';
import type { SkillRegistry, LoadedSkillPack } from './registry.js';
import { systemPromptFor } from '../runtime/prompts.js';

// SkillResolver — turns an agent's assigned skill packs into the concrete
// run-time set: composed instructions + the effective tool list.
//
// The permission rule is structural: effective tools =
//   ∪(assigned packs' suggestedTools) ∩ agent.capabilities
// A skill can say what it needs; only the Founder's capability allowlist
// decides what it gets. Uncovered needs are returned as warnings —
// surfaced, never silently granted.

export class SkillResolver {
  constructor(private registry: SkillRegistry) {}

  resolve(agent: Agent): ResolvedSkillSet {
    const warnings: string[] = [];
    const assignments = this.registry.assignmentsFor(agent.id);
    const packs = assignments
      .map(a => this.registry.packs.get(a.skillId))
      .filter((p): p is LoadedSkillPack => !!p && p.skill.enabled);

    // Backward-compatible fallback: an agent with no assignments resolves
    // to the legacy prompt + every capability-allowed tool (pre-skill
    // behavior), so custom/unassigned agents still work.
    if (packs.length === 0) {
      const toolNames = agent.capabilities
        .flatMap(cap => allToolsRequiring(cap))
        .filter(Boolean);
      return {
        agentId: agent.id,
        skillIds: [],
        instructions: systemPromptFor(agent.id),
        toolNames,
        warnings: ['no skill packs assigned — using legacy prompt and full capability allowlist'],
      };
    }

    const suggested = new Set<string>();
    for (const pack of packs) {
      for (const t of pack.manifest.suggestedTools) suggested.add(t);
      for (const cap of pack.manifest.requiredCapabilities) {
        if (!agent.capabilities.includes(cap)) {
          warnings.push(
            `skill '${pack.skill.id}' requires '${cap}' — agent '${agent.id}' does not hold it`);
        }
      }
    }

    const toolNames: string[] = [];
    for (const name of suggested) {
      const cap = capabilityForTool(name);
      if (cap === null) {
        warnings.push(`skill suggests unknown tool '${name}' — ignored`);
        continue;
      }
      if (agent.capabilities.includes(cap)) {
        toolNames.push(name);
      } else {
        warnings.push(
          `skill suggests '${name}' but agent '${agent.id}' lacks '${cap}' — not granted`);
      }
    }

    // Shared packs first (context/evidence/communication standards), then
    // the agent's own pack — deterministic order by skill id within kind.
    const shared = packs.filter(p => p.skill.kind === 'shared')
      .sort((a, b) => a.skill.skillId.localeCompare(b.skill.skillId));
    const own = packs.filter(p => p.skill.kind === 'agent');
    const instructions = [...shared, ...own]
      .map(p => p.instructions.trim())
      .filter(Boolean)
      .join('\n\n');

    return {
      agentId: agent.id,
      skillIds: packs.map(p => p.skill.id),
      instructions: instructions || systemPromptFor(agent.id),
      toolNames,
      warnings,
    };
  }
}

function allToolsRequiring(capability: string): string[] {
  // capabilities with no mapped tools (e.g. task.decompose) contribute none
  return allToolNames().filter(n => capabilityForTool(n) === capability);
}
