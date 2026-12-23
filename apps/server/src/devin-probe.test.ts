import { describe, expect, it, afterEach, vi } from 'vitest';
import { DevinBridge } from './runtime/exec/devin.js';
import type { ExecConfig } from './config.js';
import type { ExecutionSession } from '@shos/shared';

// Adversarial probes for DevinBridge — edge cases NOT covered by the
// contract test. Each `it` documents the observed (possibly buggy)
// behavior so a fix turns it into a regression test.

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

function stub(status: number, doc: unknown) {
  vi.stubGlobal('fetch', async () => ({
    ok: status >= 200 && status < 300, status,
    statusText: `HTTP ${status}`,
    headers: { get: () => null },
    text: async () => JSON.stringify(doc),
  } as unknown as Response));
}

function stubFn(handler: (url: string) => { status: number; doc: unknown }) {
  vi.stubGlobal('fetch', async (url: string | URL) => {
    const { status, doc } = handler(String(url));
    return {
      ok: status >= 200 && status < 300, status,
      statusText: `HTTP ${status}`,
      headers: { get: () => null },
      text: async () => JSON.stringify(doc),
    } as unknown as Response;
  });
}

afterEach(() => { vi.unstubAllGlobals(); });

const bridge = () => new DevinBridge(CFG);

describe('probe: status() edge cases', () => {
  it('suspended with NO status_detail → currently "done" (optimistic)', async () => {
    stub(200, { status: 'suspended', status_detail: null });
    expect(await bridge().status(fakeSession())).toBe('done'); // observed
    stub(200, { status: 'suspended' }); // field entirely absent
    expect(await bridge().status(fakeSession())).toBe('done'); // observed
  });

  it('suspended with UPPERCASE detail — detail is lowercased, still resumable', async () => {
    stub(200, { status: 'SUSPENDED', status_detail: 'Inactivity' });
    expect(await bridge().status(fakeSession())).toBe('done');
  });

  it('suspended with unknown future detail → failed (conservative)', async () => {
    stub(200, { status: 'suspended', status_detail: 'some_new_reason_2030' });
    expect(await bridge().status(fakeSession())).toBe('failed');
  });

  it('404 (session deleted upstream) → "unknown" — polls until runTimeout', async () => {
    stub(404, { detail: 'Session not found' });
    expect(await bridge().status(fakeSession())).toBe('unknown'); // BUG?
  });

  it('500 from API → "unknown" (transient, keeps last state)', async () => {
    stub(500, { detail: 'oops' });
    expect(await bridge().status(fakeSession())).toBe('unknown');
  });

  it('empty doc (non-JSON 200 body path) → "running" — can a dead session masquerade?', async () => {
    stub(200, {});
    expect(await bridge().status(fakeSession())).toBe('running');
  });
});

describe('probe: collect() failure modes', () => {
  it('messages endpoint 500s → collect THROWS (loses all output)', async () => {
    stubFn((url) => url.includes('/messages')
      ? { status: 500, doc: { detail: 'boom' } }
      : { status: 200, doc: { pull_requests: [], acus_consumed: 0 } });
    await expect(bridge().collect(fakeSession())).rejects.toThrow(/boom|devin/); // BUG?
  });

  it('page-2 failure loses page-1 output too', async () => {
    let page = 0;
    stubFn((url) => {
      if (url.includes('/messages')) {
        page++;
        return page === 1
          ? { status: 200, doc: { items: [{ message: 'first', source: 'devin' }], end_cursor: 'c2', has_next_page: true } }
          : { status: 500, doc: { detail: 'page2 boom' } };
      }
      return { status: 200, doc: { pull_requests: [], acus_consumed: 0 } };
    });
    await expect(bridge().collect(fakeSession())).rejects.toThrow(); // BUG?
  });

  it('messages missing `items` → output empty but no crash', async () => {
    stubFn((url) => url.includes('/messages')
      ? { status: 200, doc: {} }
      : { status: 200, doc: { pull_requests: [{ pr_url: 'https://x/pr/1' }], acus_consumed: 2.5 } });
    const res = await bridge().collect(fakeSession());
    expect(res.output).toBe('');
    expect(res.diffSummary).toContain('https://x/pr/1');
    expect(res.diffSummary).toContain('2.5');
  });
});

describe('probe: stop() / usage() / sendMessage()', () => {
  it('DELETE 404 (already gone) → "abandoned" though provably stopped', async () => {
    stub(404, { detail: 'not found' });
    expect(await bridge().stop(fakeSession())).toBe('abandoned'); // BUG?
  });

  it('DELETE 200 → "stopped"', async () => {
    stub(200, {});
    expect(await bridge().stop(fakeSession())).toBe('stopped');
  });

  it('usage() 500 → acus null → recorded "unavailable" not 0', async () => {
    stub(500, { detail: 'oops' });
    expect(await bridge().usage(fakeSession())).toEqual({ acus: null });
  });

  it('sendMessage to a session with no dispatchId → EXEC_STATE 409', async () => {
    await expect(bridge().sendMessage(fakeSession(''), 'hi'))
      .rejects.toMatchObject({ code: 'EXEC_STATE' });
  });
});
