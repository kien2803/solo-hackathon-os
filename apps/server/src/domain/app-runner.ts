import { spawn, execFileSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import type { ProjectAppStatus } from '@shos/shared';
import { DomainError } from './errors.js';
import type { EventLog } from './event-log.js';
import type { ProjectService } from './projects.js';
import type { WorkspaceManager } from '../workspace/workspace.js';

// App preview — spawns the project's own dev server so the Dashboard can
// iframe it. The app lives under workspaces/<id>/app and is expected to be
// a node app with a `dev` script (the convention deliverables produce).
// The command is fixed (`npm run dev -- --port N --host 127.0.0.1`), the
// cwd is inside the workspace root — this is a typed action, not a shell.
const BASE_PORT = 5400;
const PORT_SPAN = 400;   // deterministic base per project: 5400–5799
const PORT_SCAN = 50;    // probe base..base+50 when the preferred port is busy
const PROBE_MS = 1_500;
const STARTUP_TIMEOUT_MS = 60_000;

interface Managed {
  child: ChildProcess;
  url: string;
}

function preferredPort(projectId: string): number {
  let h = 0;
  for (const ch of projectId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return BASE_PORT + (h % PORT_SPAN);
}

/** Windows permits overlapping port BINDS (a specific-IP bind succeeds
 *  over a taken wildcard), so "can I bind" cannot detect a listener.
 *  The reliable question is "does a server answer a loopback connect". */
function connectable(port: number, host: string): Promise<boolean> {
  return new Promise(resolve => {
    const sock = net.connect({ port, host });
    const done = (v: boolean) => { sock.destroy(); resolve(v); };
    sock.setTimeout(400);
    sock.once('connect', () => done(true));
    sock.once('timeout', () => done(true));
    sock.once('error', () => done(false));
  });
}

/** A port is free when nothing answers a loopback TCP connect. */
async function isPortFree(port: number): Promise<boolean> {
  return !(await connectable(port, '127.0.0.1')) && !(await connectable(port, '::1'));
}

async function probe(url: string): Promise<boolean> {
  try {
    await fetch(url, { signal: AbortSignal.timeout(PROBE_MS) });
    return true; // any HTTP response — even a 404 — means a server is up
  } catch {
    return false;
  }
}

export class AppRunner {
  private managed = new Map<string, Managed>();
  private starting = new Map<string, Promise<ProjectAppStatus>>();

  constructor(
    private projects: ProjectService,
    private workspace: WorkspaceManager,
    private events: EventLog,
    private logDir: string,
  ) {}

  async status(projectId: string): Promise<ProjectAppStatus> {
    const project = this.projects.get(projectId);
    const m = this.alive(projectId);
    const url = m?.url ?? project.appUrl;
    const hasApp = !!url || this.workspace.exists(projectId, 'app/package.json');
    const running = !!m || (url ? await probe(url) : false);
    return { hasApp, url: url ?? '', running, managed: !!m, busy: this.starting.has(projectId) };
  }

  async start(projectId: string): Promise<ProjectAppStatus> {
    const inflight = this.starting.get(projectId);
    if (inflight) return inflight;
    const p = this.startImpl(projectId).finally(() => this.starting.delete(projectId));
    this.starting.set(projectId, p);
    return p;
  }

  private async startImpl(projectId: string): Promise<ProjectAppStatus> {
    const m = this.alive(projectId);
    if (m) return this.result(projectId);
    const project = this.projects.get(projectId);
    // An already-running app wins over spawning a duplicate.
    if (project.appUrl && await probe(project.appUrl)) {
      return this.result(projectId);
    }
    const hasPkg = this.workspace.exists(projectId, 'app/package.json');
    if (!hasPkg) {
      throw new DomainError('NO_APP',
        'No runnable app in this project — expected app/package.json in the project workspace. ' +
        'If the app is already running elsewhere, set the project app URL instead.');
    }
    const port = await this.findFreePort(projectId);
    const url = `http://127.0.0.1:${port}`;
    const appDir = this.workspace.resolve(projectId, 'app');

    fs.mkdirSync(this.logDir, { recursive: true });
    const logFile = path.join(this.logDir, `app-${projectId}.log`);
    const out = fs.openSync(logFile, 'a');
    // Windows: .cmd shims can't be spawned directly since the
    // CVE-2024-27980 hardening (spawn EINVAL), so route through cmd.exe —
    // a real binary — with one constant command string (no user input).
    // POSIX: detached gives the child its own process group so stop() can
    // kill the whole tree with kill(-pid) — npm forwards signals poorly.
    const args = ['run', 'dev', '--', '--port', String(port), '--strictPort', '--host', '127.0.0.1'];
    const child = process.platform === 'win32'
      ? spawn('cmd.exe', ['/d', '/s', '/c', ['npm', ...args].join(' ')],
          { cwd: appDir, stdio: ['ignore', out, out], windowsHide: true })
      : spawn('npm', args,
          { cwd: appDir, stdio: ['ignore', out, out], detached: true });
    fs.closeSync(out); // the child holds its own descriptors

    let spawnError: Error | null = null;
    child.once('error', e => { spawnError = e; });
    try {
      await this.waitForUrl(url, child, () => spawnError);
    } catch (err) {
      await killManaged({ child, url });
      const tail = logTail(logFile);
      throw new DomainError('APP_START_FAILED',
        `The dev server did not come up on ${url} within ${STARTUP_TIMEOUT_MS / 1000}s.` +
        (tail ? ` Log tail: ${tail}` : ` Log: ${logFile}`));
    }
    this.managed.set(projectId, { child, url });
    child.once('exit', () => {
      // The dev server died on its own — forget it so the next status()
      // stops reporting it as managed-running.
      if (this.managed.get(projectId)?.child === child) this.managed.delete(projectId);
    });
    if (project.appUrl !== url) {
      this.projects.update(projectId, { appUrl: url }, 'system');
    }
    this.events.append(projectId, 'app.started', 'system', `App dev server started at ${url}`);
    return this.result(projectId);
  }

  /** Status as seen by a start() caller — the start already settled, so
   *  it is never reported as still busy. */
  private async result(projectId: string): Promise<ProjectAppStatus> {
    return { ...(await this.status(projectId)), busy: false };
  }

  async stop(projectId: string): Promise<ProjectAppStatus> {
    const m = this.alive(projectId);
    if (m) {
      await killManaged(m);
      this.managed.delete(projectId);
      this.events.append(projectId, 'app.stopped', 'system', `App dev server at ${m.url} stopped`);
    }
    return this.status(projectId);
  }

  /** Called on server shutdown — managed dev servers die with the app. */
  stopAll(): void {
    for (const [id, m] of this.managed) {
      void killManaged(m);
      this.managed.delete(id);
    }
  }

  private alive(projectId: string): Managed | undefined {
    const m = this.managed.get(projectId);
    return m && m.child.exitCode === null && !m.child.killed ? m : undefined;
  }

  private async findFreePort(projectId: string): Promise<number> {
    const base = preferredPort(projectId);
    for (let port = base; port < base + PORT_SCAN; port++) {
      if (await isPortFree(port)) return port;
    }
    throw new DomainError('APP_PORT_EXHAUSTED',
      `No free port in ${base}–${base + PORT_SCAN - 1} for the app preview.`);
  }

  private async waitForUrl(
    url: string, child: ChildProcess, spawnErr: () => Error | null,
  ): Promise<void> {
    const deadline = Date.now() + STARTUP_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const err = spawnErr();
      if (err) throw err;
      if (child.exitCode !== null) {
        throw new Error(`dev server exited with code ${child.exitCode}`);
      }
      if (await probe(url)) return;
      await new Promise(r => setTimeout(r, 750));
    }
    throw new Error('startup timeout');
  }
}

/** Kill a managed dev server. npm runs scripts through nested cmd/sh
 *  shims, so the listening process is a grandchild — and Windows parent
 *  links break across those shims, making `taskkill /T` unreliable. The
 *  port is the ground truth instead: --strictPort guarantees the dev
 *  server we spawned owns it, so we kill whoever is LISTENING on it. */
async function killManaged(m: Managed): Promise<void> {
  const port = Number(new URL(m.url).port);
  if (process.platform === 'win32') {
    if (m.child.pid) {
      spawn('taskkill', ['/pid', String(m.child.pid), '/T', '/F'], { stdio: 'ignore' });
    }
    // Give the tree a moment, then kill the port owner directly.
    for (let i = 0; i < 10 && !(await isPortFree(port)); i++) {
      await new Promise(r => setTimeout(r, 300));
    }
    if (!(await isPortFree(port))) {
      for (const pid of listenersOn(port)) {
        spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
      }
      for (let i = 0; i < 20 && !(await isPortFree(port)); i++) {
        await new Promise(r => setTimeout(r, 250));
      }
    }
  } else {
    try {
      if (m.child.pid) process.kill(-m.child.pid, 'SIGTERM'); // detached group
    } catch {
      m.child.kill('SIGTERM');
    }
    for (let i = 0; i < 10 && !(await isPortFree(port)); i++) {
      await new Promise(r => setTimeout(r, 300));
    }
    if (!(await isPortFree(port))) {
      try {
        if (m.child.pid) process.kill(-m.child.pid, 'SIGKILL');
      } catch { /* already gone */ }
    }
  }
}

/** Windows only: PIDs holding a LISTENING socket on the port (netstat). */
function listenersOn(port: number): number[] {
  try {
    const out = execFileSync('netstat', ['-ano', '-p', 'tcp'], { encoding: 'utf8' });
    const pids = new Set<number>();
    for (const line of out.split('\n')) {
      const m = line.match(/^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/);
      if (m && Number(m[1]) === port) pids.add(Number(m[2]));
    }
    return [...pids];
  } catch {
    return [];
  }
}

function logTail(file: string): string {
  try {
    const txt = fs.readFileSync(file, 'utf8');
    return txt.slice(-800).trim();
  } catch {
    return '';
  }
}
