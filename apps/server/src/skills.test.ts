import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';
import { openDatabase } from './db/database.js';
import { SkillRegistry, validateManifest } from './skills/registry.js';
import { SkillResolver } from './skills/resolver.js';
import { repoRoot } from './config.js';
import type { FastifyInstance } from 'fastify';

// Blueprint V1 Phase 1 — skill packs, registry, resolver.
// The security invariant under test: skills declare needs, the Founder's
// capability allowlist decides grants — never the other way around.

let dir: string;
let app: FastifyInstance;

function makeApp() {
  return buildApp(dir, { baseUrl: null, apiKey: null, model: null });
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shos-skills-'));
  app = makeApp();
  await app.ready();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await app.inject({
    method: method as 'GET', url: path,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });
  return { status: res.statusCode, body: res.json() };
}

describe('skill registry (real packs)', () => {
  it('loads all 10 packs from skills/ with checksums and seeding', async () => {
    const res = await call('GET', '/api/skills');
    expect(res.status).toBe(200);
    const skills = res.body.skills as Array<{ id: string; kind: string; checksum: string; manifest: { version: string } }>;
    expect(skills.filter(s => s.kind === 'agent')).toHaveLength(7);
    expect(skills.filter(s => s.kind === 'shared')).toHaveLength(3);
    for (const s of skills) {
      expect(s.id).toContain('@');
      expect(s.checksum).toMatch(/^[0-9a-f]{16}$/);
      expect(s.manifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    }
    expect(res.body.loadWarnings).toEqual([]);
  });

  it('seeds every agent with its own pack plus the three shared packs', async () => {
    const res = await call('GET', '/api/agents/builder/skills');
    expect(res.status).toBe(200);
    const ids = (res.body.assignments as Array<{ skillId: string }>).map(a => a.skillId);
    expect(ids).toContain('builder@1.1.0');
    for (const shared of ['project-context@1.0.0', 'evidence-standards@1.0.0', 'communication-standards@1.0.0']) {
      expect(ids).toContain(shared);
    }
  });
});

describe('skill resolver — skills suggest, capabilities decide', () => {
  it('builder resolves its pack tools: execution.delegate included', async () => {
    const res = await call('GET', '/api/agents/builder/skills');
    const tools = res.body.resolved.toolNames as string[];
    expect(tools).toContain('execution.delegate');
    expect(tools).toContain('artifact.write');
    expect(res.body.resolved.instructions).toContain('MVP Builder');
    expect(res.body.resolved.instructions).toContain('Evidence standards');
  });

  it('evaluator does NOT get execution.delegate — suggestion ∩ capability', async () => {
    const res = await call('GET', '/api/agents/evaluator/skills');
    const tools = res.body.resolved.toolNames as string[];
    expect(tools).toContain('artifact.write');
    expect(tools).not.toContain('execution.delegate');
    expect(tools).not.toContain('research.search');
  });

  it('orchestrator surfaces uncovered requirements as warnings — never granted', async () => {
    const res = await call('GET', '/api/agents/orchestrator/skills');
    const resolved = res.body.resolved;
    // Orchestrator holds only handoff.create as a tool-backed capability —
    // every other suggestion appears as a warning, never a granted tool.
    expect(resolved.toolNames).toEqual(['handoff.create']);
    const warnings = (resolved.warnings as string[]).join(' ');
    expect(warnings).toContain('workspace.read');
    expect(warnings).toContain('artifact.write');
  });

  it('an agent with no assignments falls back to the legacy prompt + full allowlist', async () => {
    await call('DELETE', '/api/agents/architect/skills/architect@1.1.0');
    for (const s of ['project-context@1.0.0', 'evidence-standards@1.0.0', 'communication-standards@1.0.0']) {
      await call('DELETE', `/api/agents/architect/skills/${s}`);
    }
    const res = await call('GET', '/api/agents/architect/skills');
    expect(res.body.resolved.skillIds).toEqual([]);
    expect(res.body.resolved.toolNames).toContain('artifact.write');
    expect(res.body.resolved.instructions).toContain('Solution Architect');
  });
});

describe('manifest validation', () => {
  it('rejects unknown tools and undeclared capabilities', () => {
    const base = {
      skillId: 'x', version: '1.0.0', kind: 'agent', description: 'd',
      suggestedTools: [], requiredCapabilities: [], evaluation: { criteria: [] },
    };
    expect(() => validateManifest({ ...base, suggestedTools: ['shell.exec'] }, 'd'))
      .toThrow(/unknown tool/);
    expect(() => validateManifest({
      ...base, suggestedTools: ['research.search'], requiredCapabilities: [],
    }, 'd')).toThrow(/research\.web/);
    expect(() => validateManifest({ ...base, version: 'v1' }, 'd')).toThrow(/semver/);
    expect(() => validateManifest({
      ...base, suggestedTools: ['research.search'], requiredCapabilities: ['research.web'],
    }, 'd')).not.toThrow();
  });
});

describe('assignments', () => {
  it('assign/unassign round-trips through the API', async () => {
    await call('DELETE', '/api/agents/debugger/skills/evidence-standards@1.0.0');
    let res = await call('GET', '/api/agents/debugger/skills');
    let ids = (res.body.assignments as Array<{ skillId: string }>).map(a => a.skillId);
    expect(ids).not.toContain('evidence-standards@1.0.0');

    const post = await call('POST', '/api/agents/debugger/skills', { skillId: 'evidence-standards@1.0.0' });
    expect(post.status).toBe(201);
    res = await call('GET', '/api/agents/debugger/skills');
    ids = (res.body.assignments as Array<{ skillId: string }>).map(a => a.skillId);
    expect(ids).toContain('evidence-standards@1.0.0');
  });
});

describe('hand-rolled packs', () => {
  it('registry loads a tmpdir pack and checksum detects content', () => {
    const tmp = mkdtempSync(join(tmpdir(), 'shos-packs-'));
    const packDir = join(tmp, 'agents', 'tester');
    mkdirSync(packDir, { recursive: true });
    writeFileSync(join(packDir, 'manifest.json'), JSON.stringify({
      skillId: 'tester', version: '0.1.0', kind: 'agent', description: 'test pack',
      suggestedTools: ['workspace.read_file'], requiredCapabilities: ['workspace.read'],
      evaluation: { criteria: ['works'] },
    }));
    writeFileSync(join(packDir, 'instructions.md'), 'You are a tester.');

    const dbDir = mkdtempSync(join(tmpdir(), 'shos-db-'));
    const db = openDatabase(dbDir);
    const reg = new SkillRegistry(db, tmp);
    const loaded = reg.load();
    expect(loaded).toHaveLength(1);
    expect(loaded[0].skill.id).toBe('tester@0.1.0');
    expect(loaded[0].instructions).toContain('tester');

    const resolver = new SkillResolver(reg);
    reg.seedAssignments(['tester']);
    const resolved = resolver.resolve({
      id: 'tester', name: 'T', role: 'r', description: '',
      capabilities: ['workspace.read'], model: null, status: 'idle',
      currentTaskId: null, createdAt: '',
    });
    expect(resolved.toolNames).toEqual(['workspace.read_file']);
    expect(resolved.warnings).toEqual([]);

    // A capability-stripped agent gets the warning, not the tool.
    const denied = resolver.resolve({
      id: 'tester', name: 'T', role: 'r', description: '',
      capabilities: [], model: null, status: 'idle',
      currentTaskId: null, createdAt: '',
    });
    expect(denied.toolNames).toEqual([]);
    expect(denied.warnings.join(' ')).toContain('workspace.read');

    db.close();
    rmSync(tmp, { recursive: true, force: true });
    rmSync(dbDir, { recursive: true, force: true });
  });

  it('real repo packs resolve under the production skills dir', () => {
    const dbDir = mkdtempSync(join(tmpdir(), 'shos-db-'));
    const db = openDatabase(dbDir);
    const reg = new SkillRegistry(db, join(repoRoot, 'skills'));
    const packs = reg.load();
    expect(reg.loadWarnings).toEqual([]);
    expect(packs).toHaveLength(10);
    db.close();
    rmSync(dbDir, { recursive: true, force: true });
  });
});
