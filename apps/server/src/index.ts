import fs from 'node:fs';
import path from 'node:path';
import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { loadSettings, effectiveSettings } from './config/app-settings.js';

const config = loadConfig();
// Env vars keep precedence; in-app Settings fill in what env doesn't set.
const stored = loadSettings(config.dataDir);
const eff = effectiveSettings(config, stored, process.env);

const app = buildApp(config.dataDir, eff.llm, undefined, {
  exec: eff.exec, search: config.search, skillsDir: config.skillsDir,
  firstRun: true,
});

// The launcher identifies its child by pid — Stop can target it precisely.
const pidFile = path.join(config.dataDir, '.server.pid');
fs.mkdirSync(config.dataDir, { recursive: true });
fs.writeFileSync(pidFile, String(process.pid));
const cleanup = () => { try { fs.unlinkSync(pidFile); } catch { /* gone */ } };
process.on('exit', cleanup);

app.listen({ port: config.port, host: '127.0.0.1' }).then(() => {
  console.log(`Solo Hackathon OS → http://127.0.0.1:${config.port}`);
  console.log(`Data dir: ${config.dataDir}`);
  if (eff.llm.apiKey === null) {
    console.log('Demo Mode — connect an AI provider in Settings when ready.');
  }
}).catch(err => {
  console.error(err);
  cleanup();
  process.exit(1);
});

for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.on(sig, () => {
    app.close().finally(() => process.exit(0));
  });
}
