import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// apps/server/src → repo root is ../../..
export const repoRoot = path.resolve(here, '..', '..', '..');

export interface ServerConfig {
  port: number;
  dataDir: string;
  llm: LlmConfig;
  exec: ExecConfig;
  search: SearchConfig;
  skillsDir: string;
}

export interface LlmConfig {
  baseUrl: string | null;
  apiKey: string | null;
  model: string | null;
}

// M10: how task handoffs reach an external coding agent.
// backend: 'orca' (real Orca workers via the CLI) | 'devin' (Devin API v3
// cloud sessions, billed in ACU) | 'demo' (labelled simulated result, no
// code touched) | 'disabled' (always fails).
export interface ExecConfig {
  backend: 'orca' | 'devin' | 'demo' | 'disabled';
  orcaBin: string;
  orcaAgent: string;
  /** Repo selector for worker worktrees — default: the repo the server runs in. */
  orcaRepo: string;
  dispatchTimeoutMs: number;
  pollTimeoutMs: number;
  /** Max wall-clock a backend-driven run waits for a session to settle. */
  runTimeoutMs: number;
  verifyCommands: string[];
  verifyTimeoutMs: number;
  // Devin v3 — server-side credentials only, never shipped to the client.
  devinApiKey: string | null;
  devinOrgId: string | null;
  devinBaseUrl: string;
  /** Per-session ACU cap (max_acu_limit); null = uncapped by us. */
  devinMaxAcu: number | null;
}

// M11: external research provider. Same pattern as the LLM provider:
// unset → demo provider with labelled synthetic output.
export interface SearchConfig {
  provider: string | null;
  apiKey: string | null;
  fetchTimeoutMs: number;
  fetchMaxChars: number;
  /** Operator escape hatch: allow research.fetch to reach private/local
   *  addresses (default false — SSRF guard refuses them). */
  allowPrivate: boolean;
}

const DEFAULT_VERIFY_CMDS = 'npm test,npm run typecheck,npm run build,git status --porcelain,git diff --stat';

// Tiny .env loader — founders put real credentials in <repoRoot>/.env
// (gitignored) instead of exporting vars per shell. A real environment
// variable always wins over the file. Deliberately minimal: KEY=VALUE,
// # comments, optional quotes, no interpolation.
function applyDotEnv(env: NodeJS.ProcessEnv): void {
  try {
    const text = fs.readFileSync(path.join(repoRoot, '.env'), 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
      if (!m || m[1].startsWith('#')) continue;
      if (env[m[1]] !== undefined) continue;
      env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
    }
  } catch { /* no .env — config just falls back to real env */ }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  // Only the real process env gets the file — tests pass their own map
  // and must never pick up the developer's local credentials.
  if (env === process.env) applyDotEnv(env);
  // Default is the honest simulator — real execution is opt-in like a real
  // LLM provider, so a fresh checkout can't silently pretend or fail loud.
  const backend = (env.SHOS_EXEC_BACKEND ?? 'demo') as ExecConfig['backend'];
  return {
    port: Number(env.SHOS_PORT ?? 3210),
    dataDir: env.SHOS_DATA_DIR ?? path.join(repoRoot, 'data'),
    llm: {
      baseUrl: env.SHOS_LLM_BASE_URL ?? null,
      apiKey: env.SHOS_LLM_API_KEY ?? null,
      model: env.SHOS_LLM_MODEL ?? null,
    },
    exec: {
      backend: ['orca', 'devin', 'demo', 'disabled'].includes(backend) ? backend : 'demo',
      orcaBin: env.SHOS_EXEC_ORCA_BIN ?? 'orca',
      orcaAgent: env.SHOS_EXEC_ORCA_AGENT ?? 'codex',
      orcaRepo: env.SHOS_EXEC_ORCA_REPO ?? repoRoot,
      dispatchTimeoutMs: Number(env.SHOS_EXEC_DISPATCH_TIMEOUT_MS ?? 120_000),
      pollTimeoutMs: Number(env.SHOS_EXEC_POLL_TIMEOUT_MS ?? 15_000),
      runTimeoutMs: Number(env.SHOS_EXEC_RUN_TIMEOUT_MS ?? 30 * 60_000),
      verifyCommands: (env.SHOS_VERIFY_CMDS ?? DEFAULT_VERIFY_CMDS)
        .split(',').map(s => s.trim()).filter(Boolean),
      verifyTimeoutMs: Number(env.SHOS_VERIFY_TIMEOUT_MS ?? 300_000),
      devinApiKey: env.SHOS_EXEC_DEVIN_API_KEY ?? null,
      devinOrgId: env.SHOS_EXEC_DEVIN_ORG_ID ?? null,
      devinBaseUrl: env.SHOS_EXEC_DEVIN_BASE_URL ?? 'https://api.devin.ai',
      devinMaxAcu: env.SHOS_EXEC_DEVIN_MAX_ACU != null
        ? Number(env.SHOS_EXEC_DEVIN_MAX_ACU) : null,
    },
    search: {
      provider: env.SHOS_SEARCH_PROVIDER ?? null,
      apiKey: env.SHOS_SEARCH_API_KEY ?? null,
      fetchTimeoutMs: Number(env.SHOS_SEARCH_FETCH_TIMEOUT_MS ?? 10_000),
      fetchMaxChars: Number(env.SHOS_SEARCH_FETCH_MAX_CHARS ?? 40_000),
      allowPrivate: env.SHOS_SEARCH_ALLOW_PRIVATE === '1',
    },
    skillsDir: env.SHOS_SKILLS_DIR ?? path.join(repoRoot, 'skills'),
  };
}
