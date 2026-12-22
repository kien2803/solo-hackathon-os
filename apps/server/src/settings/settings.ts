import type { ExecConfig, LlmConfig } from '../config.js';
import type { StoredSettings } from '../config/app-settings.js';
import { loadSettings, saveSettings, maskSecret } from '../config/app-settings.js';
import { SecretStore } from '../config/secret-store.js';
import { DomainError } from '../domain/errors.js';
import type { MutableProvider } from '../runtime/providers/mutable.js';
import { resolveProvider } from '../runtime/providers/index.js';
import type { ExecutionService } from '../domain/executions.js';
import type { ExecutionBridge } from '../runtime/exec/bridge.js';
import type { EventLog } from '../domain/event-log.js';

const BACKENDS = new Set(['demo', 'devin', 'orca', 'disabled']);

/**
 * SettingsService — the in-app configuration path (Settings screen).
 * Owns persisted app settings (secrets encrypted via SecretStore) and
 * live-applies changes: the LLM provider is swapped inside MutableProvider,
 * Devin credentials land on the shared ExecConfig the bridge reads per
 * call, and the default backend flows through ExecutionService.
 *
 * Environment variables keep precedence — a group managed by env is
 * read-only here (`ENV_MANAGED`), never silently overridden.
 */
export class SettingsService {
  private store: SecretStore;

  constructor(
    private dataDir: string,
    private deps: {
      provider: MutableProvider;
      execConfig: ExecConfig;
      bridges: Map<string, ExecutionBridge>;
      executions: ExecutionService;
      events?: EventLog;
    },
    private env: NodeJS.ProcessEnv = process.env,
  ) {
    this.store = new SecretStore(dataDir);
  }

  private envManaged = {
    llm: (): boolean =>
      Boolean(this.env.SHOS_LLM_API_KEY || this.env.SHOS_LLM_BASE_URL || this.env.SHOS_LLM_MODEL),
    devin: (): boolean =>
      Boolean(this.env.SHOS_EXEC_DEVIN_API_KEY || this.env.SHOS_EXEC_DEVIN_ORG_ID
        || this.env.SHOS_EXEC_DEVIN_BASE_URL || this.env.SHOS_EXEC_DEVIN_MAX_ACU),
    backend: (): boolean => Boolean(this.env.SHOS_EXEC_BACKEND),
  };

  load(): StoredSettings {
    return loadSettings(this.dataDir, this.store);
  }

  /** Masked, non-secret view — the only shape the API may return. */
  view(): {
    llm: { configured: boolean; source: 'env' | 'app' | null;
      baseUrl: string | null; model: string | null; apiKeySet: boolean };
    devin: { configured: boolean; source: 'env' | 'app' | null;
      orgIdMasked: string | null; baseUrl: string; maxAcu: number | null; apiKeySet: boolean };
    execBackend: { value: string; source: 'env' | 'app' | null };
    dataDir: string;
  } {
    const stored = this.load();
    const cfg = this.deps.execConfig;
    const envLlm = this.envManaged.llm();
    const envDevin = this.envManaged.devin();
    const envBackend = this.envManaged.backend();
    // configured mirrors resolveProvider(): all three fields must be set
    // on the winning source — a partial env group still yields demo.
    const llmConfigured = envLlm
      ? Boolean(this.env.SHOS_LLM_API_KEY && this.env.SHOS_LLM_BASE_URL && this.env.SHOS_LLM_MODEL)
      : Boolean(stored.llm?.apiKey && stored.llm.baseUrl && stored.llm.model);
    return {
      llm: {
        configured: llmConfigured,
        source: envLlm ? 'env' : (stored.llm ? 'app' : null),
        // Non-secret fields are displayable; the key itself never leaves.
        baseUrl: envLlm ? (this.env.SHOS_LLM_BASE_URL ?? null) : (stored.llm?.baseUrl ?? null),
        model: envLlm ? (this.env.SHOS_LLM_MODEL ?? null) : (stored.llm?.model ?? null),
        apiKeySet: envLlm ? Boolean(this.env.SHOS_LLM_API_KEY) : Boolean(stored.llm?.apiKey),
      },
      devin: {
        configured: Boolean(cfg.devinApiKey && cfg.devinOrgId),
        source: envDevin ? 'env' : (stored.devin ? 'app' : null),
        orgIdMasked: maskSecret(cfg.devinOrgId),
        baseUrl: cfg.devinBaseUrl,
        maxAcu: cfg.devinMaxAcu,
        apiKeySet: Boolean(cfg.devinApiKey),
      },
      execBackend: {
        value: cfg.backend,
        source: envBackend ? 'env' : (stored.execBackend ? 'app' : null),
      },
      dataDir: this.dataDir,
    };
  }

  updateLlm(input: { baseUrl: string; model: string; apiKey?: string }): void {
    if (this.envManaged.llm()) {
      throw new DomainError('ENV_MANAGED',
        'AI provider is set via environment variables — change them in .env or the shell.', 409);
    }
    const baseUrl = input.baseUrl?.trim().replace(/\/+$/, '');
    const model = input.model?.trim();
    if (!baseUrl || !/^https?:\/\//.test(baseUrl)) {
      throw new DomainError('BAD_INPUT', 'API Base URL must start with http:// or https://');
    }
    if (!model) throw new DomainError('BAD_INPUT', 'Model name is required');
    const stored = this.load();
    const apiKey = input.apiKey?.trim() || stored.llm?.apiKey;
    if (!apiKey) throw new DomainError('BAD_INPUT', 'API key is required');
    const next: StoredSettings = {
      ...stored, llm: { baseUrl, model, apiKey },
    };
    saveSettings(this.dataDir, next, this.store);
    // Live-apply: the very next request uses the real provider — no restart.
    this.deps.provider.set(resolveProvider({ baseUrl, apiKey, model }));
    this.deps.events?.append('', 'settings.updated', 'human',
      'AI reasoning provider configured via Settings');
  }

  updateDevin(input: { apiKey?: string; orgId?: string; baseUrl?: string; maxAcu?: number | null }): void {
    if (this.envManaged.devin()) {
      throw new DomainError('ENV_MANAGED',
        'Devin credentials are set via environment variables — change them in .env or the shell.', 409);
    }
    const stored = this.load();
    const apiKey = input.apiKey?.trim() || stored.devin?.apiKey;
    const orgId = input.orgId?.trim() || stored.devin?.orgId;
    if (!apiKey) throw new DomainError('BAD_INPUT', 'Devin API key is required');
    if (!orgId) throw new DomainError('BAD_INPUT', 'Devin Organization ID is required');
    const baseUrl = (input.baseUrl?.trim() || stored.devin?.baseUrl || 'https://api.devin.ai')
      .replace(/\/+$/, '');
    if (!/^https:\/\//.test(baseUrl)) {
      throw new DomainError('BAD_INPUT', 'Devin base URL must be https://');
    }
    const maxAcu = input.maxAcu === undefined
      ? (stored.devin?.maxAcu ?? null)
      : (input.maxAcu === null ? null : Number(input.maxAcu));
    if (maxAcu !== null && (!Number.isFinite(maxAcu) || maxAcu <= 0)) {
      throw new DomainError('BAD_INPUT', 'ACU cap must be a positive number or empty');
    }
    saveSettings(this.dataDir, {
      ...stored, devin: { apiKey, orgId, baseUrl, maxAcu },
    }, this.store);
    // The bridge reads execConfig at call time — mutating applies now.
    const cfg = this.deps.execConfig;
    cfg.devinApiKey = apiKey;
    cfg.devinOrgId = orgId;
    cfg.devinBaseUrl = baseUrl;
    cfg.devinMaxAcu = maxAcu;
    this.deps.events?.append('', 'settings.updated', 'human',
      'Devin execution provider configured via Settings');
  }

  clearLlm(): void {
    const stored = this.load();
    delete stored.llm;
    saveSettings(this.dataDir, stored, this.store);
    this.deps.provider.set(resolveProvider({ baseUrl: null, apiKey: null, model: null }));
    this.deps.events?.append('', 'settings.updated', 'human',
      'AI reasoning provider disconnected via Settings');
  }

  clearDevin(): void {
    const stored = this.load();
    delete stored.devin;
    saveSettings(this.dataDir, stored, this.store);
    const cfg = this.deps.execConfig;
    cfg.devinApiKey = null;
    cfg.devinOrgId = null;
    cfg.devinBaseUrl = 'https://api.devin.ai';
    cfg.devinMaxAcu = null;
    this.deps.events?.append('', 'settings.updated', 'human',
      'Devin execution provider disconnected via Settings');
  }

  setExecBackend(backend: string): void {
    if (this.envManaged.backend()) {
      throw new DomainError('ENV_MANAGED',
        'The default execution backend is set via SHOS_EXEC_BACKEND — change it there.', 409);
    }
    if (!BACKENDS.has(backend)) {
      throw new DomainError('BAD_INPUT',
        `backend must be one of ${[...BACKENDS].join(', ')}`);
    }
    const stored = this.load();
    saveSettings(this.dataDir, { ...stored, execBackend: backend }, this.store);
    this.deps.execConfig.backend = backend as ExecConfig['backend'];
    this.deps.executions.setDefaultBackend(backend);
    this.deps.events?.append('', 'settings.updated', 'human',
      `Default execution backend set to '${backend}'`);
  }
}
