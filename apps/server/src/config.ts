import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// apps/server/src → repo root is ../../..
export const repoRoot = path.resolve(here, '..', '..', '..');

export interface ServerConfig {
  port: number;
  dataDir: string;
  llm: LlmConfig;
}

export interface LlmConfig {
  baseUrl: string | null;
  apiKey: string | null;
  model: string | null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return {
    port: Number(env.SHOS_PORT ?? 3210),
    dataDir: env.SHOS_DATA_DIR ?? path.join(repoRoot, 'data'),
    llm: {
      baseUrl: env.SHOS_LLM_BASE_URL ?? null,
      apiKey: env.SHOS_LLM_API_KEY ?? null,
      model: env.SHOS_LLM_MODEL ?? null,
    },
  };
}
