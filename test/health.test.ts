import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { startDemoApp, type RunningDemoApp } from '../examples/demo-app/server.js';
import { checkHealth, type Clock } from '../src/runner/health.js';

/** A clock where sleeping just moves time forward. */
function fakeClock(): Clock & { sleeps: number[] } {
  let t = 0;
  const sleeps: number[] = [];
  return {
    sleeps,
    now: () => t,
    sleep: async (ms) => {
      sleeps.push(ms);
      t += ms;
    },
  };
}

const once = { path: '/api/health', timeoutMs: 2000, retryForMs: 0, retryEveryMs: 1000 };

let app: RunningDemoApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('health gate', () => {
  it('passes when the app answers 2xx', async () => {
    app = await startDemoApp();
    const result = await checkHealth({ ...once, baseUrl: app.url });
    expect(result).toMatchObject({ id: 'health', suite: 'health', status: 'pass', attempts: 1 });
    expect(result.detail).toMatch(/^GET \/api\/health 200/);
  });

  it('fails with http_5xx when the app answers 503', async () => {
    app = await startDemoApp({ bugs: ['down'] });
    const result = await checkHealth({ ...once, baseUrl: app.url });
    expect(result.status).toBe('fail');
    expect(result.failure).toMatchObject({ kind: 'http_5xx', request: { method: 'GET', path: '/api/health', status: 503 } });
  });

  it('fails with unreachable when nothing listens on the port', async () => {
    const free = createServer();
    await new Promise<void>((resolve) => free.listen(0, '127.0.0.1', resolve));
    const { port } = free.address() as AddressInfo;
    await new Promise<void>((resolve) => free.close(() => resolve()));

    const result = await checkHealth({ ...once, baseUrl: `http://127.0.0.1:${port}` });
    expect(result.status).toBe('fail');
    expect(result.failure?.kind).toBe('unreachable');
    expect(result.failure?.message).toContain('ECONNREFUSED');
  });

  it('keeps retrying for the whole window before giving up', async () => {
    app = await startDemoApp({ bugs: ['down'] });
    const clock = fakeClock();
    const result = await checkHealth(
      { path: '/api/health', baseUrl: app.url, timeoutMs: 2000, retryForMs: 30_000, retryEveryMs: 10_000 },
      clock,
    );
    expect(result.status).toBe('fail');
    expect(result.attempts).toBe(4);
    expect(clock.sleeps).toEqual([10_000, 10_000, 10_000]);
    expect(result.detail).toContain('4 attempts over 30 s');
  });

  it('passes as soon as the app comes back inside the window', async () => {
    let calls = 0;
    const flaky = createServer((_req, res) => {
      calls++;
      res.writeHead(calls <= 2 ? 503 : 200).end();
    });
    await new Promise<void>((resolve) => flaky.listen(0, '127.0.0.1', resolve));
    const { port } = flaky.address() as AddressInfo;
    try {
      const result = await checkHealth(
        { path: '/health', baseUrl: `http://127.0.0.1:${port}`, timeoutMs: 2000, retryForMs: 60_000, retryEveryMs: 5000 },
        fakeClock(),
      );
      expect(result).toMatchObject({ status: 'pass', attempts: 3 });
    } finally {
      flaky.closeAllConnections();
      await new Promise<void>((resolve) => flaky.close(() => resolve()));
    }
  });
});
