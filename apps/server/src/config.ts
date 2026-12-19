import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
// apps/server/src → repo root is ../../..
export const repoRoot = path.resolve(here, '..', '..', '..');

export interface ServerConfig {
  port: number;
  dataDir: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  return {
    port: Number(env.SHOS_PORT ?? 3210),
    dataDir: env.SHOS_DATA_DIR ?? path.join(repoRoot, 'data'),
  };
}
