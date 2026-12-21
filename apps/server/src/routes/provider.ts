import type { FastifyInstance } from 'fastify';
import { DomainError } from '../domain/errors.js';
import type { Services } from '../services.js';

export function registerProviderRoutes(app: FastifyInstance, s: Services): void {
  app.get('/api/runtime/provider', async () => ({
    name: s.provider.name,
    demo: s.provider.isDemo,
    model: s.provider.model,
  }));

  // M8a: perform a small, fixed provider request without exposing credentials
  // or raw upstream error bodies to the browser. Demo mode is reported as
  // skipped: it must never be mistaken for a successful real-provider check.
  let providerCheckActive = false;
  app.post('/api/runtime/provider/check', async (_req, reply) => {
    if (providerCheckActive) {
      throw new DomainError(
        'PROVIDER_CHECK_ACTIVE',
        'a provider connection check is already in progress',
        409,
      );
    }

    if (s.provider.isDemo) {
      return {
        ok: false,
        demo: true,
        provider: s.provider.name,
        model: s.provider.model,
        latencyMs: null,
        message: 'Demo Mode is active. Configure SHOS_LLM_BASE_URL, SHOS_LLM_API_KEY, and SHOS_LLM_MODEL, then restart the server to test a real provider.',
      };
    }

    providerCheckActive = true;
    const startedAt = Date.now();
    try {
      const result = await s.provider.generate({
        messages: [{ role: 'user', content: 'Reply with exactly: SHOS_PROVIDER_OK' }],
        temperature: 0,
      });
      // Diagnostic calls are real consumption — ledger them (not gated by
      // budget: a budget wall must never mask a connectivity diagnostic).
      s.usage.record({
        provider: s.provider.name, model: s.provider.model,
        kind: 'llm_tokens',
        inputTokens: result.usage?.promptTokens ?? null,
        outputTokens: result.usage?.completionTokens ?? null,
        metricSource: result.usage ? 'actual' : 'unavailable',
      });
      const latencyMs = Date.now() - startedAt;
      const ok = result.content.trim().length > 0;
      return {
        ok,
        demo: false,
        provider: s.provider.name,
        model: s.provider.model,
        latencyMs,
        message: ok
          ? 'Provider connection successful.'
          : 'The provider responded but returned an empty text response.',
      };
    } catch {
      // Do not forward provider error bodies: they can contain request or
      // account details that should remain server-side.
      return reply.send({
        ok: false,
        demo: false,
        provider: s.provider.name,
        model: s.provider.model,
        latencyMs: Date.now() - startedAt,
        message: 'Provider connection failed. Check the base URL, API key, model name, network access, and provider availability. Detailed upstream errors are not shown here.',
      });
    } finally {
      providerCheckActive = false;
    }
  });
}
