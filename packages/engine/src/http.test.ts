import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const dir = mkdtempSync(join(tmpdir(), 'frithly-http-'));
process.env.HOST_STATE_FILE = join(dir, 'state.json');
process.env.SCANNER_MIN_GAP_MS = '300';
const { get, hostGroup, hostStatus } = await import('./http');

let server: Server; let base = '';
const hits: Record<string, number[]> = {};
beforeAll(async () => {
  server = createServer((req, res) => {
    const path = req.url ?? '/';
    (hits[path] ??= []).push(Date.now());
    if (path.startsWith('/limit')) { res.writeHead(429, { 'retry-after': '5' }); res.end('slow down'); return; }
    if (path.startsWith('/denied')) { res.writeHead(403); res.end('<html><title>Access Denied</title>You don\'t have permission</html>'); return; }
    if (path.startsWith('/missing')) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'content-type': 'text/plain' }); res.end('ok');
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => server.close());

describe('polite http', () => {
  it('groups subdomains under one budget', () => {
    expect(hostGroup('acme.wd5.myworkdayjobs.com')).toBe('myworkdayjobs.com');
    expect(hostGroup('myjobs.adp.com')).toBe('adp.com');
    expect(hostGroup('www.shop.co.uk')).toBe('shop.co.uk');
  });

  it('queues parallel requests to one site instead of bursting', async () => {
    await Promise.all([get(`${base}/a1`, { skipRobots: true }), get(`${base}/a2`, { skipRobots: true }), get(`${base}/a3`, { skipRobots: true })]);
    const times = ['/a1', '/a2', '/a3'].map((p) => hits[p][0]).sort();
    expect(times[1] - times[0]).toBeGreaterThanOrEqual(250);
    expect(times[2] - times[1]).toBeGreaterThanOrEqual(250);
  });

  it('a normal 404 is an answer, not a refusal', async () => {
    const r = await get(`${base}/missing`, { skipRobots: true });
    expect(r?.status).toBe(404);
    expect(hostStatus().some((h) => h.pausedUntil)).toBe(false);
  });

  it('pauses the whole site after a 429, and saves the pause to disk', async () => {
    await get(`${base}/limit`, { skipRobots: true });
    const before = hits['/b'] ?? [];
    const r = await get(`${base}/b`, { skipRobots: true });
    expect(r).toBeNull();
    expect(hits['/b'] ?? []).toEqual(before); // no request was made
    const saved = JSON.parse(readFileSync(process.env.HOST_STATE_FILE!, 'utf8'));
    expect(Object.values(saved)[0]).toMatchObject({ strikes: 1 });
  });
});

describe('block pages', () => {
  it('treats an Access Denied page as a refusal', async () => {
    vi.resetModules();
    process.env.HOST_STATE_FILE = join(dir, 'state2.json');
    const fresh = await import('./http');
    // Different port = different site for the limits.
    const other = createServer((_, res) => { res.writeHead(403); res.end('<title>Access Denied</title>'); });
    await new Promise<void>((r) => other.listen(0, '127.0.0.1', () => r()));
    const url = `http://localhost:${(other.address() as { port: number }).port}`;
    await fresh.get(`${url}/x`, { skipRobots: true });
    expect(fresh.hostStatus().find((h) => h.reason?.includes('block page'))).toBeTruthy();
    other.close();
  });
});
