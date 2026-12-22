import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
// The launcher is plain Node ESM — imported directly for unit coverage.
import {
  nodeVersionOk, readConfiguredPort, portState, waitForHealth,
  dependenciesInstalled, webBuilt, stopServer, REQUIRED_NODE,
// @ts-expect-error — plain-JS script outside the tsc project; vitest resolves it.
} from '../../scripts/launch.mjs';

// Launcher lifecycle logic: version gate, port state machine, dependency
// detection, health waiting, duplicate-instance reuse, graceful stop —
// all with REAL sockets, no mocks.

let servers: http.Server[] = [];

beforeEach(() => { servers = []; });
afterEach(async () => {
  await Promise.all(servers.map(s => new Promise<void>(r => s.close(() => r()))));
});

/** Stand up a tiny HTTP responder; returns its real port. */
async function serve(handler: http.RequestListener): Promise<number> {
  const srv = http.createServer(handler);
  servers.push(srv);
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  return (srv.address() as AddressInfo).port;
}

const shosHealth = (req: http.IncomingMessage, res: http.ServerResponse) => {
  if (req.url === '/api/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, service: 'solo-hackathon-os' }));
  } else {
    res.writeHead(404).end();
  }
};

async function freePort(): Promise<number> {
  // Bind-and-release is inherently racy, but for a free-port assertion it
  // only needs to be free AT the moment of the probe.
  const srv = http.createServer();
  await new Promise<void>(r => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as AddressInfo).port;
  await new Promise<void>(r => srv.close(() => r()));
  return port;
}

describe('version gate', () => {
  it('requires Node 22.5+', () => {
    expect(nodeVersionOk('22.5.0')).toBe(true);
    expect(nodeVersionOk('v22.5.0')).toBe(true);
    expect(nodeVersionOk('22.4.9')).toBe(false);
    expect(nodeVersionOk('23.0.0')).toBe(true);
    expect(nodeVersionOk('20.19.0')).toBe(false);
    expect(REQUIRED_NODE).toBe('22.5.0');
  });
});

describe('port state machine — single instance protection', () => {
  it('detects our running server (reuse), foreign services, and free ports', async () => {
    const ours = await serve(shosHealth);
    expect(await portState(ours)).toBe('ours');

    const foreign = await serve((_req, res) => { res.writeHead(200); res.end('hello'); });
    expect(await portState(foreign)).toBe('foreign');

    expect(await portState(await freePort())).toBe('free');
  });

  it('waitForHealth resolves once the app answers, times out on a dead port', async () => {
    const port = await serve(shosHealth);
    expect(await waitForHealth(port, { timeoutMs: 3000, intervalMs: 25 })).toBe(true);
    const dead = await freePort();
    expect(await waitForHealth(dead, { timeoutMs: 300, intervalMs: 25 })).toBe(false);
  });
});

describe('dependency + build detection', () => {
  it('only installs when markers are missing', () => {
    const everything = () => true;
    const nothing = () => false;
    const half = (p: string) => !p.includes('vite');
    expect(dependenciesInstalled('/x', everything)).toBe(true);
    expect(dependenciesInstalled('/x', nothing)).toBe(false);
    expect(dependenciesInstalled('/x', half)).toBe(false);
    expect(webBuilt('/x', (p: string) => p.endsWith('index.html'))).toBe(true);
    expect(webBuilt('/x', nothing)).toBe(false);
  });
});

describe('port configuration', () => {
  it('env wins, .env second, 3210 default', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shos-launch-'));
    try {
      expect(readConfiguredPort(root, {})).toBe(3210);
      fs.writeFileSync(path.join(root, '.env'), 'SHOS_PORT=4321\nOTHER=1\n');
      expect(readConfiguredPort(root, {})).toBe(4321);
      expect(readConfiguredPort(root, { SHOS_PORT: '5555' })).toBe(5555);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('graceful shutdown', () => {
  it('stopServer reports not-running on a free port', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shos-launch-'));
    const r = await stopServer(await freePort(), dir);
    expect(r).toEqual({ stopped: false, reason: 'not-running' });
  });

  it('stopServer drives the shutdown endpoint until the port frees', async () => {
    let srv: http.Server;
    const port = await new Promise<number>(resolve => {
      srv = http.createServer((req, res) => {
        if (req.url === '/api/health') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: true, service: 'solo-hackathon-os' }));
        } else if (req.url === '/api/shutdown' && req.method === 'POST') {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end('{"ok":true}');
          setTimeout(() => srv!.close(), 20); // graceful, like the real app
        } else {
          res.writeHead(404).end();
        }
      });
      srv.listen(0, '127.0.0.1', () => resolve((srv!.address() as AddressInfo).port));
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shos-launch-'));
    const r = await stopServer(port, dir);
    expect(r.stopped).toBe(true);
    expect(r.forced).toBeUndefined();
  });
});
