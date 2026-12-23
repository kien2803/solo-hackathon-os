import { describe, expect, it, afterEach, vi } from 'vitest';
import { DevinBridge } from './runtime/exec/devin.js';
import type { ExecConfig } from './config.js';
import type { ExecutionSession } from '@shos/shared';

// Devin v3 API contract — verified against docs.devin.ai/api-reference/v3.
// Two behaviors this file pins down with a mocked fetch (no network):
//  1. A COMPLETED session reports status 'running' + status_detail
//     'finished' — 'exit' appears only once the session process ends.
//  2. Message pagination takes `after=<end_cursor>` — NOT `cursor`.

const CFG: ExecConfig = {
  backend: 'devin', orcaBin: 'orca', orcaAgent: 'codex', orcaRepo: '.',
  dispatchTimeoutMs: 5000, pollTimeoutMs: 5000, runTimeoutMs: 10_000,
  verifyCommands: [], verifyTimeoutMs: 5000,
  devinApiKey: 'key', devinOrgId: 'org-1',
  devinBaseUrl: 'https://api.test', devinMaxAcu: null,
};

function fakeSession(dispatchId = 'devin-x'): ExecutionSession {
  return {
    id: 'exec-x', projectId: 'p', taskId: null, agentId: 'builder',
    backend: 'devin', status: 'running', instructions: '',
    worktree: null, dispatchId, runId: null, worktreeId: null,
    repoId: null, resultSummary: '', diffSummary: '', pullRequests: [], remoteStatusDetail: '',
    verifyCommand: '', verifyStatus: '', verifyOutput: '',
    stopOutcome: '', remotePending: false,
    createdAt: '', updatedAt: '',
  };
}

/** Installs a fetch stub driven by a route table; returns captured calls. */
function stubFetch(handler: (url: string) => unknown): string[] {
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string | URL) => {
    calls.push(String(url));
    const doc = handler(String(url));
    return {
      ok: true, status: 200,
      headers: { get: () => null },
      text: async () => JSON.stringify(doc),
    } as unknown as Response;
  });
  return calls;
}

afterEach(() => { vi.unstubAllGlobals(); });

describe('DevinBridge.status — v3 status/status_detail contract', () => {
  const bridge = new DevinBridge(CFG);
  const doc = (d: Record<string, unknown>) => () => d;

  it("'running' + status_detail 'finished' is DONE — the real completion signal", async () => {
    stubFetch(doc({ status: 'running', status_detail: 'finished' }));
    expect(await bridge.status(fakeSession())).toBe('done');
  });

  it("'exit' is done; 'suspended'/'error' are failed; live states are running", async () => {
    stubFetch(doc({ status: 'exit' }));
    expect(await bridge.status(fakeSession())).toBe('done');
    stubFetch(doc({ status: 'suspended', status_detail: 'usage_limit_exceeded' }));
    expect(await bridge.status(fakeSession())).toBe('failed');
    stubFetch(doc({ status: 'error' }));
    expect(await bridge.status(fakeSession())).toBe('failed');
    // Real-world: Devin auto-suspends idle sessions even after finishing
    // work (observed 2026-12-22 — PR produced, then 'inactivity'). That
    // is a collectable end state, not a failure.
    stubFetch(doc({ status: 'suspended', status_detail: 'inactivity' }));
    expect(await bridge.status(fakeSession())).toBe('done');
    stubFetch(doc({ status: 'suspended', status_detail: 'user_request' }));
    expect(await bridge.status(fakeSession())).toBe('done');
    stubFetch(doc({ status: 'running', status_detail: 'working' }));
    expect(await bridge.status(fakeSession())).toBe('running');
    stubFetch(doc({ status: 'new' }));
    expect(await bridge.status(fakeSession())).toBe('running');
  });

  it('statuses match exactly — a hypothetical "unfinished" is not "finished"', async () => {
    stubFetch(doc({ status: 'running', status_detail: 'unfinished_work' }));
    expect(await bridge.status(fakeSession())).toBe('running');
  });
});

describe('DevinBridge.collect — v3 message pagination', () => {
  it('page 2+ requests carry after=<end_cursor>, not cursor=', async () => {
    const calls = stubFetch((url) => {
      if (url.includes('/messages')) {
        if (!url.includes('?')) {
          return { items: [{ message: 'm1', source: 'devin' }],
            end_cursor: 'cur-2', has_next_page: true };
        }
        return { items: [{ message: 'm2', source: 'devin' }],
          end_cursor: 'cur-3', has_next_page: false };
      }
      return { pull_requests: [], acus_consumed: 1 };
    });
    const bridge = new DevinBridge(CFG);
    const res = await bridge.collect(fakeSession());
    const msgCalls = calls.filter(c => c.includes('/messages'));
    expect(msgCalls).toHaveLength(2);
    expect(msgCalls[0]).not.toContain('after=');
    expect(msgCalls[1]).toContain('after=cur-2');
    expect(msgCalls[1]).not.toContain('cursor=');
    expect(res.output).toContain('m1');
    expect(res.output).toContain('m2');
  });
});
