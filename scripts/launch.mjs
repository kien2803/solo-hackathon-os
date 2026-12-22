#!/usr/bin/env node
/**
 * Solo Hackathon OS — one-click launcher.
 *
 * `node scripts/launch.mjs`          start (or reuse) the app, open the browser
 * `node scripts/launch.mjs --stop`   graceful shutdown of the running server
 *
 * Pure Node — runs before dependencies are guaranteed, so it must not
 * import workspace packages. All logic is exported for tests; the side-
 * effecting main() only runs when invoked directly.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HEALTH_PATH = '/api/health';
const APP_MARKER = 'solo-hackathon-os';
export const REQUIRED_NODE = '22.5.0';

export function nodeVersionOk(version, required = REQUIRED_NODE) {
  const a = String(version).replace(/^v/, '').split('.').map(Number);
  const b = required.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}

/** Port resolution mirrors the server's: env > .env > 3210. */
export function readConfiguredPort(root = repoRoot, env = process.env) {
  if (env.SHOS_PORT) return Number(env.SHOS_PORT);
  try {
    const text = fs.readFileSync(path.join(root, '.env'), 'utf8');
    const m = text.match(/^\s*SHOS_PORT\s*=\s*(\d+)/m);
    if (m) return Number(m[1]);
  } catch { /* no .env */ }
  return 3210;
}

/**
 * What is on the port right now?
 *  'ours'    → /api/health answers with the app marker (reuse it)
 *  'foreign' → something answers but it isn't this app (port conflict)
 *  'free'    → nothing listening
 */
export async function portState(port, fetchImpl = fetch) {
  try {
    const res = await fetchImpl(`http://127.0.0.1:${port}${HEALTH_PATH}`, {
      signal: AbortSignal.timeout(2000),
    });
    if (!res.ok) return 'foreign';
    const body = await res.json();
    return body?.service === APP_MARKER ? 'ours' : 'foreign';
  } catch {
    return (await tcpOpen(port)) ? 'foreign' : 'free';
  }
}

function tcpOpen(port) {
  return new Promise(resolve => {
    const s = net.connect({ host: '127.0.0.1', port });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
    s.setTimeout(1500, () => { s.destroy(); resolve(false); });
  });
}

export async function waitForHealth(port, {
  timeoutMs = 90_000, intervalMs = 500, fetchImpl = fetch,
} = {}) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if ((await portState(port, fetchImpl)) === 'ours') return true;
    if (Date.now() > deadline) return false;
    await new Promise(r => setTimeout(r, intervalMs));
  }
}

const DEP_MARKERS = ['node_modules/fastify', 'node_modules/tsx', 'node_modules/vite'];

export function dependenciesInstalled(root = repoRoot, exists = fs.existsSync) {
  return DEP_MARKERS.every(m => exists(path.join(root, m)));
}

export function webBuilt(root = repoRoot, exists = fs.existsSync) {
  return exists(path.join(root, 'apps', 'web', 'dist', 'index.html'));
}

const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

function runStep(label, args, cwd = repoRoot) {
  return new Promise((resolve, reject) => {
    console.log(`\n▸ ${label}…`);
    // On Windows npm IS npm.cmd — post-CVE-2024-27980 Node refuses to
    // spawn .cmd directly (EINVAL) and shell:true only concatenates args
    // (DEP0190). cmd.exe is a real .exe: spawns cleanly, args stay separate.
    const win = process.platform === 'win32';
    const child = win
      ? spawn('cmd.exe', ['/d', '/s', '/c', ...args], { cwd, stdio: 'inherit' })
      : spawn(args[0], args.slice(1), { cwd, stdio: 'inherit' });
    child.on('error', reject);
    child.on('exit', code =>
      code === 0 ? resolve() : reject(new Error(`${label} failed (exit ${code})`)));
  });
}

export function openBrowser(url) {
  const [cmd, args] = process.platform === 'win32'
    ? ['cmd', ['/c', 'start', '""', url]]
    : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  const child = spawn(cmd, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}

/** Graceful stop: the loopback-only shutdown endpoint, with a pid-file
 *  kill as the fallback when the process is wedged. */
export async function stopServer(port, dataDir, fetchImpl = fetch) {
  if ((await portState(port, fetchImpl)) !== 'ours') {
    return { stopped: false, reason: 'not-running' };
  }
  try {
    await fetchImpl(`http://127.0.0.1:${port}/api/shutdown`, {
      method: 'POST', signal: AbortSignal.timeout(5000),
    });
  } catch { /* may already be gone — verify below */ }
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (!(await tcpOpen(port))) return { stopped: true };
    await new Promise(r => setTimeout(r, 300));
  }
  // Wedged — fall back to terminating the recorded pid.
  try {
    const pid = Number(fs.readFileSync(path.join(dataDir, '.server.pid'), 'utf8').trim());
    if (pid) { process.kill(pid); return { stopped: true, forced: true }; }
  } catch { /* pid file gone or kill failed */ }
  return { stopped: false, reason: 'unresponsive' };
}

async function main() {
  const args = process.argv.slice(2);
  const port = readConfiguredPort();
  const dataDir = process.env.SHOS_DATA_DIR ?? path.join(repoRoot, 'data');
  const url = `http://127.0.0.1:${port}`;

  console.log('Solo Hackathon OS');
  console.log('─'.repeat(40));

  if (!nodeVersionOk(process.versions.node)) {
    console.error(`✗ Node.js ${REQUIRED_NODE}+ is required — you have v${process.versions.node}.`);
    console.error('  Install the LTS release from https://nodejs.org and try again.');
    process.exit(1);
  }

  if (args.includes('--stop')) {
    console.log('Stopping…');
    const r = await stopServer(port, dataDir);
    console.log(r.stopped
      ? `✓ Stopped${r.forced ? ' (forced)' : ''}.`
      : r.reason === 'not-running' ? 'Nothing was running.' : '✗ Server did not stop.');
    process.exit(r.stopped || r.reason === 'not-running' ? 0 : 1);
  }

  // Single instance: a healthy server on the port IS the app — reuse it.
  const state = await portState(port);
  if (state === 'ours') {
    console.log(`✓ Already running at ${url} — reopening the workspace.`);
    if (!args.includes('--no-browser')) openBrowser(url);
    return;
  }
  if (state === 'foreign') {
    console.error(`✗ Port ${port} is already used by another program.`);
    console.error(`  Stop it, or set SHOS_PORT to a free port and restart.`);
    process.exit(1);
  }

  if (!dependenciesInstalled()) {
    const ci = fs.existsSync(path.join(repoRoot, 'package-lock.json')) ? 'ci' : 'install';
    await runStep(`Installing dependencies (npm ${ci})`, [npmCmd, ci]);
  } else {
    console.log('✓ Dependencies already installed');
  }

  if (!webBuilt()) {
    await runStep('Building the workspace UI (npm run build)', [npmCmd, 'run', 'build']);
  } else {
    console.log('✓ Workspace UI already built');
  }

  // One child, one lifecycle: the API serves the built UI, so this is the
  // only process the launcher owns.
  const logsDir = path.join(dataDir, 'logs');
  fs.mkdirSync(logsDir, { recursive: true });
  const logStream = fs.createWriteStream(path.join(logsDir, 'server.log'), { flags: 'a' });
  logStream.write(`\n── launch ${new Date().toISOString()} ──\n`);
  const tee = chunk => { logStream.write(chunk); };
  console.log('\n▸ Starting the application…');
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', path.join('apps', 'server', 'src', 'index.ts')],
    { cwd: repoRoot, env: process.env },
  );
  child.stdout.on('data', d => { process.stdout.write(d); tee(d); });
  child.stderr.on('data', d => { process.stderr.write(d); tee(d); });

  const shutdown = () => { try { child.kill('SIGTERM'); } catch { /* gone */ } };
  process.on('SIGINT', () => { shutdown(); });
  process.on('SIGTERM', () => { shutdown(); });
  process.on('exit', shutdown);
  child.on('error', err => {
    console.error(`✗ Could not start the server: ${err.message}`);
    process.exit(1);
  });

  console.log(`▸ Waiting for the workspace to come up at ${url}…`);
  // Bail immediately if the child crashes — no point polling a dead server.
  const ready = await Promise.race([
    waitForHealth(port),
    new Promise(resolve => child.once('exit', () => resolve(false))),
  ]);
  if (!ready) {
    console.error('✗ The server did not become ready in time.');
    console.error(`  Check the log: ${path.join(logsDir, 'server.log')}`);
    shutdown();
    process.exit(1);
  }
  console.log(`\n✓ Solo Hackathon OS is ready at ${url}`);
  console.log('  Keep this window open while you work — closing it stops the app.');
  if (!args.includes('--no-browser')) openBrowser(url);

  child.on('exit', code => {
    console.log(`\nServer exited${code ? ` (code ${code})` : ''}.`);
    process.exit(code ?? 0);
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch(err => {
    console.error(`\n✗ ${err.message}`);
    process.exit(1);
  });
}
