import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { now } from '@shos/shared';
import type { Skill, SkillManifest, SkillAssignment } from '@shos/shared';
import { parseJson } from '../db/database.js';
import { DomainError } from '../domain/errors.js';
import { capabilityForTool } from '../runtime/tools.js';

// SkillRegistry — loads versioned skill packs from the repo and records
// them in SQLite. Content lives in files (git-versioned); the DB tracks
// assignments, active versions and checksums so drift is visible.
//
// Security rule (blueprint): a skill declares the tools it needs; it can
// never grant itself permissions. The resolver intersects suggestions
// with agent.capabilities — this registry only records what exists.

interface SkillRow {
  id: string; skill_id: string; version: string; kind: string;
  description: string; checksum: string; path: string; manifest: string;
  enabled: number; updated_at: string;
}

interface AssignmentRow {
  agent_id: string; skill_id: string; assigned_by: string; created_at: string;
}

export interface LoadedSkillPack {
  skill: Skill;
  manifest: SkillManifest;
  instructions: string;
}

// A manifest may only reference tools that exist in the registry.
const knownTool = (name: string) => capabilityForTool(name) !== null;

export function validateManifest(raw: unknown, dir: string): SkillManifest {
  const m = raw as Partial<SkillManifest>;
  const bad = (msg: string) => new DomainError('SKILL_INVALID', `${dir}: ${msg}`);
  if (typeof m.skillId !== 'string' || !m.skillId) throw bad('manifest.skillId required');
  if (typeof m.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(m.version)) {
    throw bad(`manifest.version must be semver (got '${m.version}')`);
  }
  if (m.kind !== 'agent' && m.kind !== 'shared') throw bad("manifest.kind must be 'agent'|'shared'");
  if (typeof m.description !== 'string') throw bad('manifest.description required');
  for (const t of m.suggestedTools ?? []) {
    if (!knownTool(t)) throw bad(`suggestedTools references unknown tool '${t}'`);
  }
  for (const t of m.suggestedTools ?? []) {
    const cap = capabilityForTool(t);
    if (cap && !(m.requiredCapabilities ?? []).includes(cap)) {
      throw bad(`suggested tool '${t}' needs '${cap}' — declare it in requiredCapabilities`);
    }
  }
  return {
    skillId: m.skillId,
    version: m.version,
    kind: m.kind,
    description: m.description,
    activation: m.activation ?? '',
    requiredInputs: m.requiredInputs ?? [],
    workflow: m.workflow ?? [],
    expectedOutputs: m.expectedOutputs ?? [],
    suggestedTools: m.suggestedTools ?? [],
    requiredCapabilities: m.requiredCapabilities ?? [],
    evaluation: m.evaluation ?? { criteria: [] },
  };
}

function toSkill(r: SkillRow): Skill {
  return {
    id: r.id, skillId: r.skill_id, version: r.version,
    kind: r.kind as Skill['kind'], description: r.description,
    checksum: r.checksum, path: r.path,
    enabled: r.enabled === 1, updatedAt: r.updated_at,
  };
}

function toAssignment(r: AssignmentRow): SkillAssignment {
  return { agentId: r.agent_id, skillId: r.skill_id, assignedBy: r.assigned_by, createdAt: r.created_at };
}

export class SkillRegistry {
  /** In-memory packs keyed by skills.id (`skillId@version`). */
  packs = new Map<string, LoadedSkillPack>();
  /** Load warnings — e.g. a directory missing manifest.json. */
  readonly loadWarnings: string[] = [];

  constructor(private db: DatabaseSync, private skillsDir: string) {}

  /** Scan the skills dir, validate every pack, upsert the skills table. */
  load(): LoadedSkillPack[] {
    this.packs.clear();
    this.loadWarnings.length = 0;
    for (const kind of ['shared', 'agents'] as const) {
      const root = path.join(this.skillsDir, kind);
      if (!fs.existsSync(root)) continue;
      for (const entry of fs.readdirSync(root, { withFileTypes: true }).sort()) {
        if (!entry.isDirectory()) continue;
        const dir = path.join(root, entry.name);
        try {
          const pack = this.loadPack(dir, `${kind}/${entry.name}`);
          this.packs.set(pack.skill.id, pack);
          this.upsert(pack.skill, pack.manifest);
        } catch (e) {
          this.loadWarnings.push((e as Error).message);
        }
      }
    }
    this.repointStaleAssignments();
    return [...this.packs.values()];
  }

  /** Versioned upgrade path: assignments pin `skillId@version`, so when a
   *  pack ships a new version the old assignment dangles (the pack id no
   *  longer exists → the agent silently falls back to the legacy prompt).
   *  Re-point each dangling assignment to the loaded pack with the same
   *  skillId; record the move as a warning so it's visible. */
  private repointStaleAssignments(): void {
    const bySkillId = new Map<string, string>();
    for (const pack of this.packs.values()) {
      bySkillId.set(pack.skill.skillId, pack.skill.id);
    }
    const rows = this.db.prepare(
      'SELECT agent_id, skill_id FROM agent_skill_assignments',
    ).all() as { agent_id: string; skill_id: string }[];
    const stmt = this.db.prepare(
      'UPDATE agent_skill_assignments SET skill_id = ? WHERE agent_id = ? AND skill_id = ?');
    for (const r of rows) {
      if (this.packs.has(r.skill_id)) continue;
      const base = r.skill_id.split('@')[0];
      const target = bySkillId.get(base);
      if (target && target !== r.skill_id) {
        stmt.run(target, r.agent_id, r.skill_id);
        this.loadWarnings.push(
          `assignment ${r.agent_id} → ${r.skill_id} repointed to ${target}`);
      }
    }
  }

  /** First-boot seeding: each agent gets its same-named pack plus every
   *  enabled shared pack. Idempotent — never overwrites existing rows. */
  seedAssignments(agentIds: string[]): void {
    const n = (this.db.prepare('SELECT COUNT(*) AS n FROM agent_skill_assignments')
      .get() as { n: number }).n;
    if (n > 0) return;
    const t = now();
    const stmt = this.db.prepare(
      'INSERT OR IGNORE INTO agent_skill_assignments (agent_id, skill_id, assigned_by, created_at) VALUES (?, ?, ?, ?)');
    for (const pack of this.packs.values()) {
      if (pack.skill.kind === 'agent' && agentIds.includes(pack.skill.skillId)) {
        stmt.run(pack.skill.skillId, pack.skill.id, 'system', t);
      }
    }
    for (const agentId of agentIds) {
      for (const pack of this.packs.values()) {
        if (pack.skill.kind === 'shared') stmt.run(agentId, pack.skill.id, 'system', t);
      }
    }
  }

  list(): Skill[] {
    const rows = this.db.prepare('SELECT * FROM skills ORDER BY kind, skill_id')
      .all() as unknown as SkillRow[];
    return rows.map(toSkill);
  }

  manifestOf(skillId: string): SkillManifest | null {
    const row = this.db.prepare('SELECT manifest FROM skills WHERE id = ?')
      .get(skillId) as { manifest: string } | undefined;
    return row ? parseJson(row.manifest, null) : null;
  }

  assignmentsFor(agentId: string): SkillAssignment[] {
    const rows = this.db.prepare(
      'SELECT * FROM agent_skill_assignments WHERE agent_id = ? ORDER BY created_at',
    ).all(agentId) as unknown as AssignmentRow[];
    return rows.map(toAssignment);
  }

  assign(agentId: string, skillId: string, actor = 'human'): SkillAssignment {
    const skill = this.db.prepare('SELECT id FROM skills WHERE id = ?').get(skillId);
    if (!skill) throw new DomainError('NOT_FOUND', `Skill '${skillId}'`);
    this.db.prepare(
      'INSERT OR REPLACE INTO agent_skill_assignments (agent_id, skill_id, assigned_by, created_at) VALUES (?, ?, ?, ?)',
    ).run(agentId, skillId, actor, now());
    return { agentId, skillId, assignedBy: actor, createdAt: now() };
  }

  unassign(agentId: string, skillId: string): void {
    this.db.prepare(
      'DELETE FROM agent_skill_assignments WHERE agent_id = ? AND skill_id = ?',
    ).run(agentId, skillId);
  }

  private loadPack(dir: string, relPath: string): LoadedSkillPack {
    const manifestPath = path.join(dir, 'manifest.json');
    const instrPath = path.join(dir, 'instructions.md');
    if (!fs.existsSync(manifestPath)) {
      throw new DomainError('SKILL_INVALID', `${relPath}: missing manifest.json`);
    }
    const manifestRaw = fs.readFileSync(manifestPath, 'utf8');
    const instructions = fs.existsSync(instrPath) ? fs.readFileSync(instrPath, 'utf8') : '';
    const manifest = validateManifest(JSON.parse(manifestRaw), relPath);
    const checksum = crypto.createHash('sha256')
      .update(manifestRaw).update('\0').update(instructions).digest('hex').slice(0, 16);
    const skill: Skill = {
      id: `${manifest.skillId}@${manifest.version}`,
      skillId: manifest.skillId, version: manifest.version, kind: manifest.kind,
      description: manifest.description, checksum, path: relPath,
      enabled: true, updatedAt: now(),
    };
    return { skill, manifest, instructions };
  }

  private upsert(skill: Skill, manifest: SkillManifest): void {
    this.db.prepare(`
      INSERT INTO skills (id, skill_id, version, kind, description, checksum, path, manifest, enabled, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
      ON CONFLICT(id) DO UPDATE SET
        description = excluded.description, checksum = excluded.checksum,
        path = excluded.path, manifest = excluded.manifest, updated_at = excluded.updated_at
    `).run(skill.id, skill.skillId, skill.version, skill.kind, skill.description,
      skill.checksum, skill.path, JSON.stringify(manifest), skill.updatedAt);
  }
}
