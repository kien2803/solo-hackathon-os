import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from './app.js';
import type { FastifyInstance } from 'fastify';

// App preview — the AppRunner spawns a dev server from
// workspaces/<id>/app so the Dashboard can iframe it. These tests stay
// away from real spawns (no npm install in CI): they cover the status
// contract, the NO_APP guard, appUrl validation, and stop() as a no-op.

let dir: string;
let app: FastifyInstance;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'shos-app-'));
  app = buildApp(dir);
  await app.ready();
});
afterEach(async () => {
  await app.close();
  rmSync(dir, { recursive: true, force: true });
});

async function makeProject(): Promise<{ id: string }> {
  const res = await app.inject({
    method: 'POST', url: '/api/projects', payload: { name: 'P' },
  });
  return res.json() as { id: string };
}

function seedApp(id: string): void {
  const appDir = join(dir, 'workspaces', id, 'app');
  mkdirSync(appDir, { recursive: true });
  writeFileSync(join(appDir, 'package.json'), '{"scripts":{"dev":"vite"}}');
}

describe('app preview', () => {
  it('reports no app for a fresh project', async () => {
    const { id } = await makeProject();
    const res = await app.inject({ method: 'GET', url: `/api/projects/${id}/app` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      hasApp: false, url: '', running: false, managed: false, busy: false,
    });
  });

  it('detects app/package.json in the project workspace', async () => {
    const { id } = await makeProject();
    seedApp(id);
    const st = (await app.inject({ method: 'GET', url: `/api/projects/${id}/app` })).json();
    expect(st.hasApp).toBe(true);
    expect(st.running).toBe(false);
    expect(st.managed).toBe(false);
  });

  it('refuses to start when there is nothing to run', async () => {
    const { id } = await makeProject();
    const res = await app.inject({ method: 'POST', url: `/api/projects/${id}/app/start` });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('NO_APP');
  });

  it('validates and round-trips a manual appUrl', async () => {
    const { id } = await makeProject();
    const bad = await app.inject({
      method: 'PATCH', url: `/api/projects/${id}`, payload: { appUrl: 'not-a-url' },
    });
    expect(bad.statusCode).toBe(400);
    const badProto = await app.inject({
      method: 'PATCH', url: `/api/projects/${id}`, payload: { appUrl: 'file:///etc/passwd' },
    });
    expect(badProto.statusCode).toBe(400);

    const ok = await app.inject({
      method: 'PATCH', url: `/api/projects/${id}`, payload: { appUrl: 'http://127.0.0.1:1' },
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().appUrl).toBe('http://127.0.0.1:1');

    const st = (await app.inject({ method: 'GET', url: `/api/projects/${id}/app` })).json();
    expect(st.url).toBe('http://127.0.0.1:1');
    expect(st.hasApp).toBe(true);
    expect(st.running).toBe(false); // nothing answers on port 1
  });

  it('stop() is a no-op when nothing is managed', async () => {
    const { id } = await makeProject();
    const res = await app.inject({ method: 'POST', url: `/api/projects/${id}/app/stop` });
    expect(res.statusCode).toBe(200);
    expect(res.json().running).toBe(false);
  });
});
