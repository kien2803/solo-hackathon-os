import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';
import { waitForRun } from './test-utils.js';
import type { FastifyInstance } from 'fastify';
import type { LLMProvider, LLMResponse } from './runtime/providers/types.js';
import type { EvidenceItem } from '@shos/shared';

// Provider that emits a canned sequence of tool calls on the first
// generate(), then a final text response — drives evidence.record through
// the real engine path.
class ScriptedProvider implements LLMProvider {
  name = 'scripted';
  isDemo = true;
  model = 'scripted';
  calls: { name: string; arguments: Record<string, unknown> }[] = [];
  private used = false;
  async generate(): Promise<LLMResponse> {
    if (!this.used && this.calls.length) {
      this.used = true;
      return {
        content: '',
        toolCalls: this.calls.map((c, i) => ({ id: `c${i}`, ...c })),
      };
    }
    return { content: 'done', toolCalls: [] };
  }
}

let dir: string;
let app: FastifyInstance;
let scripted: ScriptedProvider;
let useScripted = false;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shos-ev-'));
  scripted = new ScriptedProvider();
  app = buildApp(dir, { baseUrl: null, apiKey: null, model: null },
    useScripted ? scripted : undefined);
  await app.ready();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
  useScripted = false;
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  const res = await app.inject({
    method: method as 'GET',
    url: path,
    payload: body === undefined ? undefined : JSON.stringify(body),
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });
  return { status: res.statusCode, body: res.json() };
}

async function createProject() {
  const res = await call('POST', '/api/projects', { name: 'EvP', goal: 'test' });
  expect(res.status).toBe(201);
  return res.body as { id: string };
}

describe('evidence register', () => {
  it('records evidence with defaults and emits an event', async () => {
    const p = await createProject();
    const res = await call('POST', `/api/projects/${p.id}/evidence`, {
      kind: 'claim', statement: 'users save 30 min/day', source: 'pilot interviews',
    });
    expect(res.status).toBe(201);
    const item = res.body as EvidenceItem;
    expect(item.status).toBe('unverified');
    expect(item.kind).toBe('claim');
    const events = (await call('GET', `/api/projects/${p.id}/events`)).body;
    expect(events.some((e: { type: string }) => e.type === 'evidence.recorded')).toBe(true);
  });

  it('validates input: bad kind, empty statement, verified without source', async () => {
    const p = await createProject();
    expect((await call('POST', `/api/projects/${p.id}/evidence`, {
      kind: 'vibes', statement: 'x',
    })).status).toBe(400);
    expect((await call('POST', `/api/projects/${p.id}/evidence`, {
      kind: 'claim', statement: '',
    })).status).toBe(400);
    const res = await call('POST', `/api/projects/${p.id}/evidence`, {
      kind: 'claim', statement: 'we are great', status: 'verified',
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe('BAD_INPUT');
  });

  it('verifies only with a source; refuted stays as audit trail', async () => {
    const p = await createProject();
    const a = (await call('POST', `/api/projects/${p.id}/evidence`, {
      kind: 'observation', statement: 'support tickets mention X',
    })).body as EvidenceItem;

    // verify without source → rejected
    expect((await call('PATCH', `/api/evidence/${a.id}`, { status: 'verified' })).status).toBe(400);
    // verify with source → ok
    const verified = (await call('PATCH', `/api/evidence/${a.id}`, {
      status: 'verified', source: 'ticket export 2026-12-20',
    })).body as EvidenceItem;
    expect(verified.status).toBe('verified');
    // stripping the source while verified → rejected (validate runs on result)
    expect((await call('PATCH', `/api/evidence/${a.id}`, { source: '' })).status).toBe(400);

    const b = (await call('POST', `/api/projects/${p.id}/evidence`, {
      kind: 'claim', statement: 'competitor has no mobile app',
    })).body as EvidenceItem;
    const refuted = (await call('PATCH', `/api/evidence/${b.id}`, {
      status: 'refuted', notes: 'they shipped one last month',
    })).body as EvidenceItem;
    expect(refuted.status).toBe('refuted');
    // still listed — the register keeps wrong claims visible
    const all = (await call('GET', `/api/projects/${p.id}/evidence`)).body as EvidenceItem[];
    expect(all.map(e => e.id)).toContain(b.id);
  });

  it('filters by kind and status', async () => {
    const p = await createProject();
    await call('POST', `/api/projects/${p.id}/evidence`, { kind: 'claim', statement: 'c1' });
    await call('POST', `/api/projects/${p.id}/evidence`, { kind: 'benchmark', statement: 'b1' });
    const claims = (await call('GET', `/api/projects/${p.id}/evidence?kind=claim`)).body;
    expect(claims).toHaveLength(1);
    const unverified = (await call('GET', `/api/projects/${p.id}/evidence?status=unverified`)).body;
    expect(unverified).toHaveLength(2);
  });

  it('agents record evidence during runs — always unverified', async () => {
    useScripted = true;
    await app.close();
    app = buildApp(dir, { baseUrl: null, apiKey: null, model: null }, scripted);
    await app.ready();
    const p = await createProject();
    const task = (await call('POST', `/api/projects/${p.id}/tasks`, {
      title: 'Research', assignedAgent: 'research', acceptanceCriteria: ['c'],
    })).body as { id: string };
    scripted.calls = [
      { name: 'evidence.record', arguments: {
        kind: 'claim', statement: 'users love it', status: 'verified', source: 'made up',
      } },
      { name: 'artifact.write', arguments: {
        path: 'research/problem-brief.md', content: '# brief',
      } },
    ];
    const accepted = (await call('POST', `/api/tasks/${task.id}/run`)).body as { id: string };
    await waitForRun(app, accepted.id);
    const items = (await call('GET', `/api/projects/${p.id}/evidence`)).body as EvidenceItem[];
    expect(items).toHaveLength(1);
    expect(items[0].status).toBe('unverified'); // agent could not self-verify
    expect(items[0].createdBy).toBe('agent:research');
  });
});

describe('readiness report', () => {
  it('fails a bare project, versions artifacts, and cites evidence by id', async () => {
    const p = await createProject();
    const ev = (await call('POST', `/api/projects/${p.id}/evidence`, {
      kind: 'claim', statement: 'market is big',
    })).body as EvidenceItem;

    const res = await call('POST', `/api/projects/${p.id}/readiness-report`);
    expect(res.status).toBe(201);
    expect(res.body.verdict).toBe('not_ready'); // missing all 5 deliverables
    const checks = res.body.checks as { id: string; status: string }[];
    expect(checks.find(c => c.id === 'problem-brief')!.status).toBe('fail');
    expect(checks.find(c => c.id === 'evidence')!.status).toBe('warn'); // recorded but unverified

    expect(res.body.report.path).toBe('submission/readiness-report.md');
    expect(res.body.checklist.path).toBe('submission/demo-checklist.md');
    // the report's evidence table traces each statement to its record id
    const content = (await call(
      'GET', `/api/projects/${p.id}/file?path=submission/readiness-report.md`)).body;
    expect(content.content).toContain(ev.id);
    expect(content.content).toContain('market is big');

    // regeneration versions both artifacts
    const again = await call('POST', `/api/projects/${p.id}/readiness-report`);
    expect(again.body.report.version).toBe(2);
    expect(again.body.checklist.version).toBe(2);
  });

  it('demo checklist lists unverified assertions as fallback risks', async () => {
    const p = await createProject();
    await call('POST', `/api/projects/${p.id}/evidence`, {
      kind: 'demo_assertion', statement: 'live summarisation works offline',
    });
    const res = await call('POST', `/api/projects/${p.id}/readiness-report`);
    const content = (await call(
      'GET', `/api/projects/${p.id}/file?path=submission/demo-checklist.md`)).body;
    expect(content.content).toContain('live summarisation works offline');
    expect(content.content).toContain('Do not rely on');
    expect(content.content).toContain('recorded video');
  });

  it('progress report now includes the evidence snapshot', async () => {
    const p = await createProject();
    await call('POST', `/api/projects/${p.id}/evidence`, {
      kind: 'claim', statement: 'competitors ignore offline mode',
    });
    const res = await call('POST', `/api/projects/${p.id}/progress-report`);
    expect(res.body.report).toContain('Evidence: 1 record(s)');
    expect(res.body.report).toContain('competitors ignore offline mode');
  });
});
