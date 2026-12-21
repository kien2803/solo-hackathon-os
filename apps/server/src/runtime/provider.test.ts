import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../app.js';
import { waitForRun } from '../test-utils.js';
import type { FastifyInstance } from 'fastify';
import type { ChatMessage, LLMProvider, LLMResponse } from './providers/types.js';

const NO_LLM_CONFIG = { baseUrl: null, apiKey: null, model: null };

class SuccessfulProvider implements LLMProvider {
  name = 'test-provider';
  isDemo = false;
  model = 'test-model';
  calls = 0;
  lastMessages: ChatMessage[] = [];

  async generate(input: { messages: ChatMessage[] }): Promise<LLMResponse> {
    this.calls++;
    this.lastMessages = input.messages;
    return { content: 'SHOS_PROVIDER_OK', toolCalls: [] };
  }
}

class FailingProvider implements LLMProvider {
  name = 'test-provider';
  isDemo = false;
  model = 'test-model';

  async generate(): Promise<never> {
    throw new Error('secret-upstream-detail-must-not-be-returned');
  }
}

async function withApp<T>(provider: LLMProvider | undefined, fn: (app: FastifyInstance) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), 'shos-provider-check-'));
  const app = buildApp(dir, NO_LLM_CONFIG, provider);
  try {
    await app.ready();
    return await fn(app);
  } finally {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function check(app: FastifyInstance) {
  const res = await app.inject({ method: 'POST', url: '/api/runtime/provider/check' });
  return { status: res.statusCode, body: res.json() as {
    ok: boolean;
    demo: boolean;
    provider: string;
    model: string | null;
    latencyMs: number | null;
    message: string;
  } };
}

describe('POST /api/runtime/provider/check', () => {
  it('reports Demo Mode as skipped, not as a successful provider check', async () => {
    await withApp(undefined, async app => {
      const res = await check(app);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: false, demo: true, provider: 'demo' });
      expect(res.body.latencyMs).toBeNull();
      expect(res.body.message).toContain('Demo Mode');
    });
  });

  it('sends one fixed, tool-free request and reports the provider latency', async () => {
    const provider = new SuccessfulProvider();
    await withApp(provider, async app => {
      const res = await check(app);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: true, demo: false, provider: 'test-provider', model: 'test-model' });
      expect(res.body.latencyMs).toEqual(expect.any(Number));
      expect(provider.calls).toBe(1);
      expect(provider.lastMessages).toEqual([
        { role: 'user', content: 'Reply with exactly: SHOS_PROVIDER_OK' },
      ]);
    });
  });

  it('masks raw upstream errors from the browser response', async () => {
    await withApp(new FailingProvider(), async app => {
      const res = await check(app);
      expect(res.status).toBe(200);
      expect(res.body.ok).toBe(false);
      expect(res.body.demo).toBe(false);
      expect(res.body.message).toContain('Check the base URL');
      expect(JSON.stringify(res.body)).not.toContain('secret-upstream-detail');
    });
  });

  it('keeps upstream error detail out of run records too', async () => {
    await withApp(new FailingProvider(), async app => {
      const proj = (await app.inject({
        method: 'POST', url: '/api/projects', payload: { name: 'P' },
      })).json() as { id: string };
      const task = (await app.inject({
        method: 'POST', url: `/api/projects/${proj.id}/tasks`,
        payload: { title: 't', assignedAgent: 'research' },
      })).json() as { id: string };
      const accepted = (await app.inject({
        method: 'POST', url: `/api/tasks/${task.id}/run`,
      })).json() as { id: string };
      const run = await waitForRun(app, accepted.id);
      expect(run.status).toBe('failed');
      expect(run.error).not.toContain('secret-upstream-detail');
      expect(run.error).toContain('server log');
    });
  });
});
