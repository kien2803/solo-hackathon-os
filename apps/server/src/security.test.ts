import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';
import { isPrivateIp, guardedFetch } from './runtime/ssrf.js';
import { BraveResearchProvider } from './runtime/research.js';
import type { FastifyInstance } from 'fastify';
import type { ExecutionSession, ProjectRepository } from '@shos/shared';
import type {
  ExecutionBridge, DispatchOutcome, BridgeSessionStatus,
  CollectedResult, StopOutcome,
} from './runtime/exec/bridge.js';
import type { ExecConfig } from './config.js';

// Phase 7 — security & execution isolation:
//  - SSRF: research.fetch can never reach private/internal addresses.
//  - Repository registry: sessions only target Founder-registered repos.
//  - Routing: sessions run on the backend stamped on the row.
//  - Gate: EVERY non-demo backend requires Founder confirmation.

// ── SSRF unit tests ─────────────────────────────────────────────────────────

describe('ssrf guard — private addresses refused', () => {
  it('flags every private/reserved range', () => {
    for (const ip of [
      '127.0.0.1', '127.55.0.9', '0.0.0.0', '10.0.0.1', '10.255.0.1',
      '169.254.169.254', '172.16.0.5', '172.31.255.1', '192.168.1.1',
      '100.64.0.1', '224.0.0.1', '255.255.255.255',
      '::1', '::', 'fc00::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1',
    ]) {
      expect(isPrivateIp(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '93.184.216.34', '2606:4700:4700::1111']) {
      expect(isPrivateIp(ip), ip).toBe(false);
    }
  });

  it('guardedFetch refuses literal private IPs without hitting the network', async () => {
    for (const u of [
      'http://127.0.0.1/secret', 'http://169.254.169.254/latest/meta-data',
      'http://10.0.0.4:80/', 'https://192.168.0.1/', 'http://[::1]/',
    ]) {
      await expect(guardedFetch(u, { timeoutMs: 1000 }))
        .rejects.toMatchObject({ code: 'RESEARCH_BLOCKED' });
    }
  });

  it('guardedFetch refuses non-80/443 ports and credentialed URLs', async () => {
    await expect(guardedFetch('http://example.com:8080/x', { timeoutMs: 1000 }))
      .rejects.toMatchObject({ code: 'RESEARCH_BLOCKED' });
    await expect(guardedFetch('http://user:pw@example.com/x', { timeoutMs: 1000 }))
      .rejects.toMatchObject({ code: 'RESEARCH_BLOCKED' });
    await expect(guardedFetch('file:///etc/passwd', { timeoutMs: 1000 }))
      .rejects.toMatchObject({ code: 'BAD_ARGS' });
  });

  it('rejects a hostname resolving to a private IP', async () => {
    // 'localhost' resolves to loopback on any sane resolver.
    await expect(guardedFetch('http://localhost:80/', { timeoutMs: 1000 }))
      .rejects.toMatchObject({ code: 'RESEARCH_BLOCKED' });
  });

  it('re-validates every redirect hop — public → private is refused', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, {
      status: 302, headers: { location: 'http://169.254.169.254/x' },
    })));
    try {
      // A syntactically public literal that passes the first check —
      // the redirect target must still be refused.
      await expect(guardedFetch('http://93.184.216.34/redirect', { timeoutMs: 1000 }))
        .rejects.toMatchObject({ code: 'RESEARCH_BLOCKED' });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('brave provider fetch applies the guard (loopback refused)', async () => {
    const p = new BraveResearchProvider({
      provider: 'brave', apiKey: 'k', fetchTimeoutMs: 1000,
      fetchMaxChars: 1000, allowPrivate: false,
    });
    await expect(p.fetch('http://127.0.0.1/')).rejects
      .toMatchObject({ code: 'RESEARCH_BLOCKED' });
  });

  it('allowPrivate opt-in lets local targets through validation', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response('<html><title>t</title></html>', { status: 200 })));
    try {
      const res = await guardedFetch('http://127.0.0.1/', { timeoutMs: 1000, allowPrivate: true });
      expect(res.status).toBe(200);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

// ── registry + routing + confirmation ───────────────────────────────────────

let dir: string;
let app: FastifyInstance;
let bridges: Map<string, ExecutionBridge>;

function fakeBridge(name: string, isDemo = false):
  ExecutionBridge & { dispatched: { projectDir: string }[] } {
  return {
    name, isDemo,
    dispatched: [] as { projectDir: string }[],
    async dispatch(input): Promise<DispatchOutcome> {
      this.dispatched.push({ projectDir: input.projectDir });
      return { dispatchId: `d-${name}-1`, runId: null, worktree: '/tmp/wt', worktreeId: null };
    },
    async status(): Promise<BridgeSessionStatus> { return 'done'; },
    async collect(): Promise<CollectedResult> { return { output: 'out', diffSummary: '' }; },
    async stop(): Promise<StopOutcome> { return 'stopped'; },
  };
}

const EXEC_CFG: ExecConfig = {
  backend: 'demo', orcaBin: 'orca', orcaAgent: 'codex', orcaRepo: '.',
  dispatchTimeoutMs: 5000, pollTimeoutMs: 5000, runTimeoutMs: 5000,
  verifyCommands: ['npm test'], verifyTimeoutMs: 5000,
  devinApiKey: 'k', devinOrgId: 'o', devinBaseUrl: 'https://api.devin.ai',
  devinMaxAcu: null,
};

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shos-sec-'));
  bridges = new Map([
    ['demo', fakeBridge('demo', true)],
    ['orca', fakeBridge('orca')],
    ['devin', fakeBridge('devin')],
  ]);
  app = buildApp(dir, { baseUrl: null, apiKey: null, model: null }, undefined,
    { exec: EXEC_CFG, bridges });
  await app.ready();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await app.inject({
    method: method as 'GET',
    url: path,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });
  return { status: res.statusCode, body: res.body ? res.json() : null };
}

async function project(): Promise<{ id: string }> {
  return (await call('POST', '/api/projects', { name: 'Sec' })).body;
}
async function task(projectId: string): Promise<{ id: string }> {
  return (await call('POST', `/api/projects/${projectId}/tasks`, {
    title: 'Build slice', assignedAgent: 'builder',
  })).body;
}
// Devin sessions must be bound to a registered git_remote repo.
async function gitRepo(projectId: string): Promise<void> {
  await call('POST', `/api/projects/${projectId}/repositories`, {
    name: 'app', kind: 'git_remote', locator: 'acme/app',
  });
}

describe('repository registry', () => {
  it('register / list / default / remove lifecycle', async () => {
    const p = await project();
    const r1 = (await call('POST', `/api/projects/${p.id}/repositories`, {
      name: 'app', kind: 'local_path', locator: 'C:/code/app',
    })).body as ProjectRepository;
    expect(r1.id).toBeTruthy();
    // The first repo a project registers auto-defaults — otherwise
    // resolveFor() finds nothing and delegations fail REPO_REQUIRED.
    expect(r1.isDefault).toBe(true);

    const r2 = (await call('POST', `/api/projects/${p.id}/repositories`, {
      name: 'lib', kind: 'local_path', locator: 'C:/code/lib', isDefault: true,
    })).body as ProjectRepository;
    const list = (await call('GET', `/api/projects/${p.id}/repositories`)).body as ProjectRepository[];
    expect(list[0].id).toBe(r2.id);
    expect(list[0].isDefault).toBe(true);
    expect(list.find(r => r.id === r1.id)!.isDefault).toBe(false);

    const del = await call('DELETE', `/api/repositories/${r1.id}`);
    expect(del.status).toBe(204);
    const list2 = (await call('GET', `/api/projects/${p.id}/repositories`)).body as ProjectRepository[];
    expect(list2).toHaveLength(1);
  });

  it('rejects repos from another project in delegate', async () => {
    const p1 = await project(); const p2 = await project();
    const t = await task(p1.id);
    const foreign = (await call('POST', `/api/projects/${p2.id}/repositories`, {
      name: 'foreign', kind: 'local_path', locator: 'C:/code/foreign',
    })).body as ProjectRepository;
    const res = await call('POST', `/api/tasks/${t.id}/delegate`,
      { repoId: foreign.id, confirmed: true });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('different project');
  });
});

describe('execution gate — real backends need confirmation', () => {
  it('orca delegation without confirmed → CONFIRMATION_REQUIRED', async () => {
    const p = await project();
    await call('POST', `/api/projects/${p.id}/repositories`, {
      name: 'app', kind: 'local_path', locator: 'C:/code/app', isDefault: true,
    });
    const t = await task(p.id);
    const res = await call('POST', `/api/tasks/${t.id}/delegate`, { backend: 'orca' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('CONFIRMATION_REQUIRED');
  });

  it('confirmed orca delegation dispatches on the REGISTERED repo — never a raw path', async () => {
    const p = await project();
    const repo = (await call('POST', `/api/projects/${p.id}/repositories`, {
      name: 'app', kind: 'local_path', locator: 'C:/code/app', isDefault: true,
    })).body as ProjectRepository;
    const t = await task(p.id);
    const res = await call('POST', `/api/tasks/${t.id}/delegate`,
      { backend: 'orca', confirmed: true });
    expect(res.status).toBe(201);
    const s = res.body as ExecutionSession;
    expect(s.backend).toBe('orca');
    expect(s.repoId).toBe(repo.id);
    const dispatched = (bridges.get('orca') as unknown as
      { dispatched: { projectDir: string }[] }).dispatched;
    expect(dispatched[0].projectDir).toContain('app'); // registry locator, not caller input
  });

  it('orca without a registered repo → REPO_REQUIRED', async () => {
    const p = await project();
    const t = await task(p.id);
    const res = await call('POST', `/api/tasks/${t.id}/delegate`,
      { backend: 'orca', confirmed: true });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('REPO_REQUIRED');
  });
});

describe('execution routing', () => {
  it('project execBackend override routes delegation', async () => {
    const p = await project();
    await gitRepo(p.id);
    await call('PATCH', `/api/projects/${p.id}`, { execBackend: 'devin' });
    const t = await task(p.id);
    const res = await call('POST', `/api/tasks/${t.id}/delegate`, { confirmed: true });
    expect(res.status).toBe(201);
    expect((res.body as ExecutionSession).backend).toBe('devin');
  });

  it('explicit backend param beats the project + global default', async () => {
    const p = await project();
    const t = await task(p.id);
    const res = await call('POST', `/api/tasks/${t.id}/delegate`, { backend: 'demo' });
    expect(res.status).toBe(201);
    expect((res.body as ExecutionSession).backend).toBe('demo');
  });

  it('session keeps its own backend after config/backend changes', async () => {
    const p = await project();
    await gitRepo(p.id);
    const t = await task(p.id);
    const res = await call('POST', `/api/tasks/${t.id}/delegate`, { backend: 'devin', confirmed: true });
    const s = res.body as ExecutionSession;
    // Switch the project to demo — the session must still refresh on devin.
    await call('PATCH', `/api/projects/${p.id}`, { execBackend: 'demo' });
    const refreshed = (await call('GET', `/api/executions/${s.id}`)).body as ExecutionSession;
    expect(refreshed.backend).toBe('devin');
    expect(refreshed.status).toBe('awaiting_collection'); // fake bridge: done
  });
});
