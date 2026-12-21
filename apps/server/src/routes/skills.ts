import type { FastifyInstance } from 'fastify';
import type { Services } from '../services.js';

// Phase 1 — skill pack introspection. Read routes show what was loaded and
// how it resolves per agent; assign/unassign are Founder-level controls
// (single-user app — no auth boundary yet).
export function registerSkillRoutes(app: FastifyInstance, s: Services): void {
  // All loaded packs with manifests + load warnings.
  app.get('/api/skills', async () => ({
    skills: s.skills.list().map(sk => ({
      ...sk, manifest: s.skills.manifestOf(sk.id),
    })),
    loadWarnings: s.skills.loadWarnings,
  }));

  // Assignments + the resolved set the engine would actually run with.
  app.get('/api/agents/:id/skills', async req => {
    const agent = s.agents.get((req.params as { id: string }).id); // 404
    return {
      agent: agent.id,
      assignments: s.skills.assignmentsFor(agent.id),
      resolved: s.skillResolver.resolve(agent),
    };
  });

  app.post('/api/agents/:id/skills', {
    schema: {
      body: {
        type: 'object',
        required: ['skillId'],
        properties: { skillId: { type: 'string' } },
        additionalProperties: false,
      },
    },
  }, async (req, reply) => {
    const agentId = (req.params as { id: string }).id;
    s.agents.get(agentId); // 404
    const { skillId } = req.body as { skillId: string };
    reply.code(201);
    const a = s.skills.assign(agentId, skillId, 'human');
    s.events.append('', 'skill.assigned', 'human',
      `Skill '${skillId}' assigned to agent '${agentId}'`,
      { data: { agentId, skillId } });
    return a;
  });

  app.delete('/api/agents/:id/skills/:skillId', async req => {
    const { id, skillId } = req.params as { id: string; skillId: string };
    s.agents.get(id); // 404
    const sid = decodeURIComponent(skillId);
    s.skills.unassign(id, sid);
    s.events.append('', 'skill.unassigned', 'human',
      `Skill '${sid}' unassigned from agent '${id}'`,
      { data: { agentId: id, skillId: sid } });
    return { ok: true };
  });
}
