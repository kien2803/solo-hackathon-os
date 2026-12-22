import { spawn } from 'node:child_process';
import type { FastifyInstance } from 'fastify';
import { DomainError } from '../domain/errors.js';
import type { Services } from '../services.js';
import { OpenAiProvider } from '../runtime/providers/openai.js';
import type { LlmConfig } from '../config.js';

/**
 * Settings routes — the in-app configuration surface for the desktop
 * experience. EVERYTHING returned here is masked or non-secret: API keys
 * and org ids never appear in responses, logs, or browser storage.
 */
export function registerSettingsRoutes(
  app: FastifyInstance, s: Services,
  opts: { onShutdown?: () => void } = {},
): void {
  app.get('/api/settings', async () => s.settings.view());

  app.put('/api/settings/llm', async req => {
    const b = req.body as { baseUrl?: string; model?: string; apiKey?: string };
    s.settings.updateLlm({ baseUrl: b?.baseUrl ?? '', model: b?.model ?? '', apiKey: b?.apiKey });
    return s.settings.view();
  });

  app.delete('/api/settings/llm', async () => {
    s.settings.clearLlm();
    return s.settings.view();
  });

  app.put('/api/settings/devin', async req => {
    const b = req.body as {
      apiKey?: string; orgId?: string; baseUrl?: string; maxAcu?: number | null;
    };
    s.settings.updateDevin({
      apiKey: b?.apiKey, orgId: b?.orgId, baseUrl: b?.baseUrl,
      maxAcu: b?.maxAcu,
    });
    return s.settings.view();
  });

  app.delete('/api/settings/devin', async () => {
    s.settings.clearDevin();
    return s.settings.view();
  });

  app.put('/api/settings/exec-backend', async req => {
    const b = req.body as { backend?: string };
    s.settings.setExecBackend(b?.backend ?? '');
    return s.settings.view();
  });

  // Test the PROPOSED (or stored) LLM config without saving it — a failed
  // test never disturbs the working configuration. The API key may come
  // from the form or the encrypted store; it is never returned.
  app.post('/api/settings/llm/test', async req => {
    const b = (req.body ?? {}) as { baseUrl?: string; model?: string; apiKey?: string };
    const stored = s.settings.load();
    const cfg: LlmConfig = {
      baseUrl: (b.baseUrl?.trim() || stored.llm?.baseUrl || '').replace(/\/+$/, ''),
      model: b.model?.trim() || stored.llm?.model || '',
      apiKey: b.apiKey?.trim() || stored.llm?.apiKey || '',
    };
    if (!cfg.baseUrl || !cfg.model || !cfg.apiKey) {
      return { ok: false, message: 'Fill in Base URL, Model and API key first.' };
    }
    const startedAt = Date.now();
    try {
      const probe = new OpenAiProvider(cfg.baseUrl, cfg.apiKey, cfg.model);
      const r = await probe.generate({
        messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
        temperature: 0,
      });
      const ok = r.content.trim().length > 0;
      return {
        ok, latencyMs: Date.now() - startedAt,
        message: ok ? 'Connection successful — this provider is ready.' : 'The provider answered with an empty response.',
      };
    } catch (e) {
      // Generic message only — upstream bodies can contain account details.
      return { ok: false, latencyMs: Date.now() - startedAt, message: `Connection failed: ${(e as Error).message}` };
    }
  });

  // Devin probe: a read-only sessions list validates key+org in one call.
  app.post('/api/settings/devin/test', async req => {
    const b = (req.body ?? {}) as { apiKey?: string; orgId?: string; baseUrl?: string };
    const stored = s.settings.load();
    const apiKey = b.apiKey?.trim() || stored.devin?.apiKey || s.execConfig.devinApiKey;
    const orgId = b.orgId?.trim() || stored.devin?.orgId || s.execConfig.devinOrgId;
    const baseUrl = (b.baseUrl?.trim() || stored.devin?.baseUrl
      || s.execConfig.devinBaseUrl || 'https://api.devin.ai').replace(/\/+$/, '');
    if (!apiKey || !orgId) {
      return { ok: false, message: 'Enter the Devin API key and Organization ID first.' };
    }
    const startedAt = Date.now();
    try {
      const res = await fetch(
        `${baseUrl}/v3/organizations/${encodeURIComponent(orgId)}/sessions?limit=1`,
        { headers: { Authorization: `Bearer ${apiKey}` }, signal: AbortSignal.timeout(15_000) },
      );
      if (res.ok) {
        return { ok: true, latencyMs: Date.now() - startedAt, message: 'Devin connected — credentials are valid.' };
      }
      const known: Record<number, string> = {
        401: 'Devin rejected the API key — check it was copied in full.',
        403: 'Access denied — the key cannot reach this organization.',
        404: 'Organization not found — check the Organization ID.',
      };
      return {
        ok: false, latencyMs: Date.now() - startedAt,
        message: known[res.status] ?? `Devin answered HTTP ${res.status} — check the credentials.`,
      };
    } catch (e) {
      return {
        ok: false, latencyMs: Date.now() - startedAt,
        message: `Could not reach Devin: ${(e as Error).message}`,
      };
    }
  });

  // Open the data/workspace directory in the OS file manager — the
  // Settings "open workspace folder" action needs a server-side spawn;
  // a browser can't launch Explorer.
  app.post('/api/settings/open-data-dir', async () => {
    const dir = s.settings.view().dataDir;
    const [cmd, args] = process.platform === 'win32'
      ? ['explorer.exe', [dir]]
      : process.platform === 'darwin' ? ['open', [dir]] : ['xdg-open', [dir]];
    const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
    child.on('error', () => { /* opener missing — the response already sent */ });
    child.unref();
    return { ok: true, dir };
  });

  // Graceful shutdown for the launcher/Stop script — loopback only, so a
  // page on another machine (or a stray fetch) can't kill the server.
  app.post('/api/shutdown', async (req, reply) => {
    const ip = req.ip;
    if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip)) {
      throw new DomainError('FORBIDDEN', 'shutdown is only allowed from this machine', 403);
    }
    await reply.send({ ok: true, message: 'Solo Hackathon OS is shutting down.' });
    setImmediate(() => {
      if (opts.onShutdown) {
        opts.onShutdown();
      } else {
        app.close().finally(() => process.exit(0));
      }
    });
  });
}
