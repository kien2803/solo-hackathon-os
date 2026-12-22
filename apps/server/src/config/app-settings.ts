import fs from 'node:fs';
import path from 'node:path';
import type { ExecConfig, LlmConfig, ServerConfig } from '../config.js';
import { SecretStore } from './secret-store.js';

/**
 * AppSettings — configuration entered through the in-app Settings screen,
 * persisted to `<dataDir>/settings.json`. Secret fields are stored encrypted
 * via SecretStore (`*Enc` blobs); the file itself stays inside the private
 * data directory and is never served over HTTP.
 *
 * Precedence rule (spec): a real environment variable ALWAYS wins over a
 * stored value — the stored value is a fallback for when the env var is
 * absent. The settings API reports which source is in effect so the UI can
 * mark env-managed fields read-only.
 */
export interface StoredSettings {
  llm?: { baseUrl?: string; model?: string; apiKey?: string };
  devin?: { apiKey?: string; orgId?: string; baseUrl?: string; maxAcu?: number | null };
  /** Preferred default execution backend ('demo'|'devin'|'orca'|'disabled'). */
  execBackend?: string;
}

interface FileShape {
  llm?: { baseUrl?: string; model?: string; apiKeyEnc?: string };
  devin?: { apiKeyEnc?: string; orgIdEnc?: string; baseUrl?: string; maxAcu?: number | null };
  execBackend?: string;
}

function filePath(dataDir: string): string {
  return path.join(dataDir, 'settings.json');
}

export function loadSettings(dataDir: string, store = new SecretStore(dataDir)): StoredSettings {
  let raw: FileShape;
  try {
    raw = JSON.parse(fs.readFileSync(filePath(dataDir), 'utf8')) as FileShape;
  } catch {
    return {}; // no file or unreadable — nothing configured in-app yet
  }
  const un = (v?: string) => (v ? store.unprotect(v) ?? undefined : undefined);
  return {
    llm: raw.llm
      ? { baseUrl: raw.llm.baseUrl, model: raw.llm.model, apiKey: un(raw.llm.apiKeyEnc) }
      : undefined,
    devin: raw.devin
      ? {
          apiKey: un(raw.devin.apiKeyEnc), orgId: un(raw.devin.orgIdEnc),
          baseUrl: raw.devin.baseUrl, maxAcu: raw.devin.maxAcu ?? null,
        }
      : undefined,
    execBackend: raw.execBackend,
  };
}

export function saveSettings(
  dataDir: string, settings: StoredSettings, store = new SecretStore(dataDir),
): void {
  const enc = (v?: string) => (v ? store.protect(v) : undefined);
  const raw: FileShape = {
    llm: settings.llm
      ? { baseUrl: settings.llm.baseUrl, model: settings.llm.model, apiKeyEnc: enc(settings.llm.apiKey) }
      : undefined,
    devin: settings.devin
      ? {
          apiKeyEnc: enc(settings.devin.apiKey), orgIdEnc: enc(settings.devin.orgId),
          baseUrl: settings.devin.baseUrl, maxAcu: settings.devin.maxAcu ?? null,
        }
      : undefined,
    execBackend: settings.execBackend,
  };
  fs.mkdirSync(dataDir, { recursive: true });
  const tmp = filePath(dataDir) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(raw, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, filePath(dataDir)); // atomic — a crash can't leave a torn file
  try { fs.chmodSync(filePath(dataDir), 0o600); } catch { /* fs without mode bits */ }
}

export type SettingSource = 'env' | 'app' | null;

export interface EffectiveSettings {
  llm: LlmConfig;
  exec: ExecConfig;
  /** Where each effective value came from — drives read-only UI state. */
  sources: {
    llm: SettingSource;
    devin: SettingSource;
    execBackend: SettingSource;
  };
}

const envSet = (v: string | undefined) => v !== undefined && v !== '';

/**
 * Merge order: environment variable > stored app setting > config default.
 * Applies to the three founder-facing groups only — every other
 * SHOS_* knob stays env-only (advanced settings live in Settings as
 * read-only information).
 */
export function effectiveSettings(
  config: ServerConfig, stored: StoredSettings, env: NodeJS.ProcessEnv,
): EffectiveSettings {
  const envLlm = envSet(env.SHOS_LLM_API_KEY)
    || envSet(env.SHOS_LLM_BASE_URL) || envSet(env.SHOS_LLM_MODEL);
  const envDevin = envSet(env.SHOS_EXEC_DEVIN_API_KEY)
    || envSet(env.SHOS_EXEC_DEVIN_ORG_ID) || envSet(env.SHOS_EXEC_DEVIN_BASE_URL)
    || envSet(env.SHOS_EXEC_DEVIN_MAX_ACU);
  const envBackend = envSet(env.SHOS_EXEC_BACKEND);
  return {
    llm: envLlm ? config.llm : {
      baseUrl: stored.llm?.baseUrl ?? config.llm.baseUrl,
      apiKey: stored.llm?.apiKey ?? config.llm.apiKey,
      model: stored.llm?.model ?? config.llm.model,
    },
    exec: {
      ...config.exec,
      backend: envBackend
        ? config.exec.backend
        : ((stored.execBackend as ExecConfig['backend'] | undefined) ?? config.exec.backend),
      devinApiKey: envDevin ? config.exec.devinApiKey
        : (stored.devin?.apiKey ?? config.exec.devinApiKey),
      devinOrgId: envDevin ? config.exec.devinOrgId
        : (stored.devin?.orgId ?? config.exec.devinOrgId),
      devinBaseUrl: envDevin ? config.exec.devinBaseUrl
        : (stored.devin?.baseUrl ?? config.exec.devinBaseUrl),
      devinMaxAcu: envDevin ? config.exec.devinMaxAcu
        : (stored.devin?.maxAcu ?? config.exec.devinMaxAcu),
    },
    sources: {
      llm: envLlm ? 'env' : (stored.llm ? 'app' : null),
      devin: envDevin ? 'env' : (stored.devin ? 'app' : null),
      execBackend: envBackend ? 'env' : (stored.execBackend ? 'app' : null),
    },
  };
}

/** org ids are shown masked — enough to recognize which account, nothing more. */
export function maskSecret(v: string | null | undefined): string | null {
  if (!v) return null;
  if (v.length <= 6) return '••••••';
  return `${v.slice(0, 3)}•••${v.slice(-3)}`;
}
