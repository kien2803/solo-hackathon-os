import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { SecretStore } from './config/secret-store.js';
import {
  loadSettings, saveSettings, effectiveSettings, maskSecret,
} from './config/app-settings.js';
import { loadConfig } from './config.js';
import { openDatabase } from './db/database.js';
import { buildServices } from './services.js';
import type { ExecutionSession } from '@shos/shared';

// Desktop experience — in-app provider setup, encrypted secret storage,
// masked API views, live provider swap, first-run seeding, single-port
// web serving and graceful shutdown.

let dir: string;
let app: FastifyInstance;
const savedEnv: Record<string, string | undefined> = {};

const ENV_KEYS = [
  'SHOS_LLM_API_KEY', 'SHOS_LLM_BASE_URL', 'SHOS_LLM_MODEL',
  'SHOS_EXEC_BACKEND', 'SHOS_EXEC_DEVIN_API_KEY', 'SHOS_EXEC_DEVIN_ORG_ID',
];

function stashEnv() {
  for (const k of ENV_KEYS) { savedEnv[k] = process.env[k]; delete process.env[k]; }
}
function restoreEnv() {
  for (const k of ENV_KEYS) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
}

beforeEach(() => {
  stashEnv();
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shos-settings-'));
  app = buildApp(dir);
});
afterEach(async () => {
  restoreEnv();
  vi.unstubAllGlobals();
  await app.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const get = (url: string) => app.inject({ method: 'GET', url });
const put = (url: string, payload: Record<string, unknown>) =>
  app.inject({ method: 'PUT', url, payload });
const del = (url: string) => app.inject({ method: 'DELETE', url });
const post = (url: string, payload: Record<string, unknown> = {}) =>
  app.inject({ method: 'POST', url, payload });

describe('settings view — masking', () => {
  it('reports an unconfigured, honest default', async () => {
    const v = (await get('/api/settings')).json() as {
      llm: { configured: boolean; source: string | null };
      devin: { configured: boolean; orgIdMasked: string | null };
      execBackend: { value: string; source: string | null };
      dataDir: string;
    };
    expect(v.llm.configured).toBe(false);
    expect(v.llm.source).toBe(null);
    expect(v.devin.configured).toBe(false);
    expect(v.devin.orgIdMasked).toBe(null);
    expect(v.execBackend.value).toBe('demo');
    expect(v.dataDir).toBe(dir);
  });

  it('saves LLM config, flips the provider live, never echoes the key', async () => {
    const res = await put('/api/settings/llm', {
      baseUrl: 'https://api.example.com/v1', model: 'm-1', apiKey: 'sk-secret-123',
    });
    expect(res.statusCode).toBe(200);
    const body = res.body;
    expect(body).not.toContain('sk-secret-123');
    const v = res.json() as { llm: { configured: boolean; source: string; apiKeySet: boolean; baseUrl: string; model: string } };
    expect(v.llm).toMatchObject({
      configured: true, source: 'app', apiKeySet: true,
      baseUrl: 'https://api.example.com/v1', model: 'm-1',
    });
    // The live provider swapped — no restart.
    const info = (await get('/api/runtime/provider')).json() as { demo: boolean; model: string };
    expect(info.demo).toBe(false);
    expect(info.model).toBe('m-1');
  });

  it('keeps the saved key when the form sends none', async () => {
    await put('/api/settings/llm', {
      baseUrl: 'https://a/v1', model: 'm1', apiKey: 'first-key',
    });
    await put('/api/settings/llm', { baseUrl: 'https://b/v1', model: 'm2' });
    const stored = loadSettings(dir);
    expect(stored.llm?.apiKey).toBe('first-key');
    expect(stored.llm?.baseUrl).toBe('https://b/v1');
  });

  it('stores secrets encrypted — the settings file never holds plaintext', async () => {
    await put('/api/settings/llm', {
      baseUrl: 'https://a/v1', model: 'm1', apiKey: 'sk-very-secret',
    });
    const raw = fs.readFileSync(path.join(dir, 'settings.json'), 'utf8');
    expect(raw).not.toContain('sk-very-secret');
    expect(raw).toMatch(/apiKeyEnc/);
  });

  it('validates the provider fields', async () => {
    const bad = await put('/api/settings/llm', { baseUrl: 'not-a-url', model: 'm', apiKey: 'k' });
    expect(bad.statusCode).toBe(400);
    const noModel = await put('/api/settings/llm', { baseUrl: 'https://a/v1', model: '', apiKey: 'k' });
    expect(noModel.statusCode).toBe(400);
  });

  it('masks the Devin org id and flips devinConfigured', async () => {
    const res = await put('/api/settings/devin', {
      apiKey: 'devin-key', orgId: 'org-abcdef123456', maxAcu: 4,
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).not.toContain('org-abcdef123456');
    const v = res.json() as { devin: { configured: boolean; orgIdMasked: string; maxAcu: number } };
    expect(v.devin.configured).toBe(true);
    expect(v.devin.orgIdMasked).toBe('org•••456');
    expect(v.devin.maxAcu).toBe(4);
    const cfg = (await get('/api/executions/config')).json() as { devinConfigured: boolean };
    expect(cfg.devinConfigured).toBe(true);
  });

  it('disconnect clears stored config and restores honest Demo Mode', async () => {
    await put('/api/settings/llm', {
      baseUrl: 'https://a/v1', model: 'm1', apiKey: 'k',
    });
    const cleared = await del('/api/settings/llm');
    expect(cleared.statusCode).toBe(200);
    const v = cleared.json() as { llm: { configured: boolean; source: string | null } };
    expect(v.llm.configured).toBe(false);
    expect(v.llm.source).toBe(null);
    const info = (await get('/api/runtime/provider')).json() as { demo: boolean };
    expect(info.demo).toBe(true);
    expect(loadSettings(dir).llm).toBeUndefined();

    await put('/api/settings/devin', { apiKey: 'dk', orgId: 'org-y' });
    const dc = await del('/api/settings/devin');
    const dv = dc.json() as { devin: { configured: boolean; apiKeySet: boolean } };
    expect(dv.devin.configured).toBe(false);
    expect(dv.devin.apiKeySet).toBe(false);
  });

  it('env-managed groups refuse in-app edits (env wins)', async () => {
    process.env.SHOS_LLM_API_KEY = 'env-key';
    const res = await put('/api/settings/llm', {
      baseUrl: 'https://a/v1', model: 'm', apiKey: 'k',
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('ENV_MANAGED');
  });
});

describe('test-connection endpoints', () => {
  it('llm/test probes with the proposed config — success and failure', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'OK' } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    }), { status: 200 })));
    const ok = await post('/api/settings/llm/test', {
      baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'k',
    });
    expect(ok.json().ok).toBe(true);

    vi.stubGlobal('fetch', vi.fn(async () => new Response('nope', { status: 500 })));
    const bad = await post('/api/settings/llm/test', {
      baseUrl: 'https://api.example.com/v1', model: 'm', apiKey: 'k',
    });
    const rb = bad.json() as { ok: boolean; message: string };
    expect(rb.ok).toBe(false);
    expect(rb.message).toContain('failed');
  });

  it('llm/test never calls the network when fields are missing', async () => {
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    const res = await post('/api/settings/llm/test', {});
    expect(res.json().ok).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it('devin/test translates upstream statuses into plain language', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]', { status: 200 })));
    const ok = await post('/api/settings/devin/test', { apiKey: 'k', orgId: 'o' });
    expect(ok.json().ok).toBe(true);

    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 401 })));
    const bad = await post('/api/settings/devin/test', { apiKey: 'k', orgId: 'o' });
    const rb = bad.json() as { ok: boolean; message: string };
    expect(rb.ok).toBe(false);
    expect(rb.message).toContain('API key');
  });
});

describe('exec backend + lifecycle', () => {
  it('switches the default backend live and persists it', async () => {
    const res = await put('/api/settings/exec-backend', { backend: 'devin' });
    expect(res.statusCode).toBe(200);
    const cfg = (await get('/api/executions/config')).json() as { backend: string };
    expect(cfg.backend).toBe('devin');
    expect(loadSettings(dir).execBackend).toBe('devin');
    const bad = await put('/api/settings/exec-backend', { backend: 'nonsense' });
    expect(bad.statusCode).toBe(400);
  });

  it('devin credentials saved via Settings reach the live bridge — no restart', async () => {
    // Production-wiring regression: every real bridge must share the
    // ExecConfig updateDevin mutates — a per-bridge copy freezes boot
    // credentials and silently keeps failing EXEC_BACKEND_UNAVAILABLE.
    const db = openDatabase(dir);
    const s = buildServices(db, dir, { baseUrl: null, apiKey: null, model: null });
    try {
      const seen: Array<string | null> = [];
      vi.stubGlobal('fetch', vi.fn(async (_u: unknown, init?: RequestInit) => {
        seen.push((init?.headers as Record<string, string> | undefined)?.Authorization ?? null);
        return new Response(JSON.stringify({ status: 'running' }), { status: 200 });
      }));
      s.settings.updateDevin({ apiKey: 'dv-live-key', orgId: 'org-live-9' });
      await s.bridges.get('devin')!.status(
        { dispatchId: 'devin-x' } as unknown as ExecutionSession);
      expect(seen[0]).toBe('Bearer dv-live-key');
    } finally {
      s.runner.stop();
      db.close();
    }
  });

  it('shutdown endpoint answers on loopback and invokes the hook', async () => {
    let called = 0;
    const a = buildApp(fs.mkdtempSync(path.join(os.tmpdir(), 'shos-sd-')),
      undefined, undefined, { onShutdown: () => { called++; } });
    try {
      const res = await a.inject({ method: 'POST', url: '/api/shutdown' });
      expect(res.statusCode).toBe(200);
      await new Promise(r => setImmediate(r));
      expect(called).toBe(1);
    } finally {
      await a.close();
    }
  });
});

describe('first-run workspace', () => {
  it('seeds "My Workspace" only on a truly empty database', async () => {
    await app.close(); // the shared instance — this test owns its own dir
    const d = fs.mkdtempSync(path.join(os.tmpdir(), 'shos-first-'));
    try {
      const a = buildApp(d, undefined, undefined, { firstRun: true });
      const ps = (await a.inject({ url: '/api/projects' })).json() as { name: string }[];
      expect(ps.map(p => p.name)).toContain('My Workspace');
      // Second boot on the same data dir — preserved, no duplicates.
      await a.close();
      const b = buildApp(d, undefined, undefined, { firstRun: true });
      const ps2 = (await b.inject({ url: '/api/projects' })).json() as { name: string }[];
      expect(ps2.filter(p => p.name === 'My Workspace')).toHaveLength(1);
      await b.close();
    } finally {
      app = buildApp(dir); // fresh handle so afterEach's close is valid
      fs.rmSync(d, { recursive: true, force: true });
    }
  });

  it('existing data is preserved — no auto project when one exists', async () => {
    // First boot WITHOUT firstRun → create a project manually.
    await app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'Founder Project' } });
    await app.close();
    const b = buildApp(dir, undefined, undefined, { firstRun: true });
    const ps = (await b.inject({ url: '/api/projects' })).json() as { name: string }[];
    expect(ps).toHaveLength(1);
    expect(ps[0].name).toBe('Founder Project');
    await b.close();
    app = buildApp(dir); // keep afterEach consistent
  });
});

describe('single-port web serving', () => {
  it('serves the built UI at / with SPA fallback; /api stays JSON', async () => {
    const web = fs.mkdtempSync(path.join(os.tmpdir(), 'shos-web-'));
    fs.writeFileSync(path.join(web, 'index.html'), '<html><body>SHOS UI</body></html>');
    fs.mkdirSync(path.join(web, 'assets'));
    fs.writeFileSync(path.join(web, 'assets', 'app.js'), 'console.log(1)');
    const a = buildApp(fs.mkdtempSync(path.join(os.tmpdir(), 'shos-wd-')),
      undefined, undefined, { webDist: web });
    try {
      const root = await a.inject({ url: '/' });
      expect(root.statusCode).toBe(200);
      expect(root.body).toContain('SHOS UI');
      // Client-side routes fall back to index.html.
      const spa = await a.inject({ url: '/command' });
      expect(spa.statusCode).toBe(200);
      expect(spa.body).toContain('SHOS UI');
      // Assets are real files.
      const asset = await a.inject({ url: '/assets/app.js' });
      expect(asset.statusCode).toBe(200);
      // API misses stay honest JSON 404s.
      const apiMiss = await a.inject({ url: '/api/nope' });
      expect(apiMiss.statusCode).toBe(404);
      expect(apiMiss.json().code).toBe('NOT_FOUND');
    } finally {
      await a.close();
      fs.rmSync(web, { recursive: true, force: true });
    }
  });

  it('reports an honest error when the UI is not built', async () => {
    // The repo's real dist may exist — point at an empty dir explicitly.
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'shos-noweb-'));
    const a = buildApp(fs.mkdtempSync(path.join(os.tmpdir(), 'shos-wd2-')),
      undefined, undefined, { webDist: empty });
    try {
      const res = await a.inject({ url: '/' });
      expect(res.statusCode).toBe(404);
      expect(res.json().code).toBe('WEB_NOT_BUILT');
    } finally {
      await a.close();
      fs.rmSync(empty, { recursive: true, force: true });
    }
  });
});

describe('secret store + config merge', () => {
  it('protect/unprotect round-trips whatever the OS offers', () => {
    const store = new SecretStore(dir);
    const blob = store.protect('super-secret-value');
    expect(blob).not.toContain('super-secret-value');
    expect(store.unprotect(blob)).toBe('super-secret-value');
    expect(store.unprotect('garbage')).toBe(null);
  });

  it('saveSettings → loadSettings round-trips through encryption', async () => {
    saveSettings(dir, {
      llm: { baseUrl: 'https://a/v1', model: 'm', apiKey: 'roundtrip-key' },
      devin: { apiKey: 'dk', orgId: 'org-x', maxAcu: 7 },
      execBackend: 'devin',
    });
    const loaded = loadSettings(dir);
    expect(loaded.llm?.apiKey).toBe('roundtrip-key');
    expect(loaded.devin?.orgId).toBe('org-x');
    expect(loaded.execBackend).toBe('devin');
    expect(maskSecret('org-abcdef123456')).toBe('org•••456');
  });

  it('effectiveSettings: env always wins over stored values', () => {
    saveSettings(dir, {
      llm: { baseUrl: 'https://app/v1', model: 'app-model', apiKey: 'app-key' },
      execBackend: 'devin',
    });
    const stored = loadSettings(dir);
    const config = loadConfig({ SHOS_PORT: '3210' });
    // No env → stored values apply.
    const appEff = effectiveSettings(config, stored, {});
    expect(appEff.llm.model).toBe('app-model');
    expect(appEff.exec.backend).toBe('devin');
    expect(appEff.sources.llm).toBe('app');
    // Env set → env values win, source labelled. (loadConfig resolves the
    // env into `config`; effectiveSettings detects the managed groups.)
    const envMap = {
      SHOS_LLM_API_KEY: 'env-key', SHOS_LLM_BASE_URL: 'https://env/v1',
      SHOS_LLM_MODEL: 'env-model', SHOS_EXEC_BACKEND: 'demo',
    };
    const envEff = effectiveSettings(loadConfig(envMap), stored, envMap);
    expect(envEff.llm.model).toBe('env-model');
    expect(envEff.exec.backend).toBe('demo');
    expect(envEff.sources.llm).toBe('env');
    expect(envEff.sources.execBackend).toBe('env');
  });
});
