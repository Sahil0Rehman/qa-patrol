import { afterEach, describe, expect, it } from 'vitest';
import { parseBugs, startDemoApp, type Bug, type RunningDemoApp } from '../examples/demo-app/server.js';

let app: RunningDemoApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

async function start(bugs: Bug[] = []): Promise<RunningDemoApp> {
  app = await startDemoApp({ bugs });
  return app;
}

/** Signs in through the login form and returns the session cookie. */
async function signIn(base: string, username: string, password: string): Promise<string> {
  const res = await fetch(`${base}/login`, {
    method: 'POST',
    redirect: 'manual',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ username, password }),
  });
  expect(res.status).toBe(303);
  const cookie = res.headers.getSetCookie()[0];
  expect(cookie).toBeDefined();
  return (cookie ?? '').split(';')[0] ?? '';
}

async function get(base: string, path: string, cookie?: string): Promise<Response> {
  return fetch(`${base}${path}`, { redirect: 'manual', headers: cookie ? { cookie } : {} });
}

describe('demo app without planted bugs', () => {
  it('serves health and version without sign-in', async () => {
    const { url } = await start();
    expect((await get(url, '/api/health')).status).toBe(200);
    expect(await (await get(url, '/api/version')).json()).toEqual({ version: '1.0.0' });
  });

  it('asks for sign-in on pages and API routes', async () => {
    const { url } = await start();
    const page = await get(url, '/orders');
    expect(page.status).toBe(303);
    expect(page.headers.get('location')).toBe('/login');
    expect((await get(url, '/api/orders')).status).toBe(401);
  });

  it('rejects a wrong password', async () => {
    const { url } = await start();
    const res = await fetch(`${url}/login`, {
      method: 'POST',
      redirect: 'manual',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ username: 'admin', password: 'wrong' }),
    });
    expect(res.status).toBe(401);
    expect(await res.text()).toContain('Invalid username or password');
  });

  it('serves orders, 404s unknown ids and keeps settings admin-only', async () => {
    const { url } = await start();
    const admin = await signIn(url, 'admin', 'admin-pass');
    const viewer = await signIn(url, 'viewer', 'viewer-pass');

    const orders = (await (await get(url, '/api/orders', viewer)).json()) as { items: { id: string }[] };
    expect(orders.items).toHaveLength(3);
    expect((await get(url, `/api/orders/${orders.items[0]?.id}`, viewer)).status).toBe(200);
    expect((await get(url, '/api/orders/nope', viewer)).status).toBe(404);
    expect((await get(url, '/api/settings', admin)).status).toBe(200);
    expect((await get(url, '/api/settings', viewer)).status).toBe(403);
    expect((await get(url, '/settings', viewer)).status).toBe(403);
  });

  it('pages contain the elements the example profile expects', async () => {
    const { url } = await start();
    const admin = await signIn(url, 'admin', 'admin-pass');
    expect(await (await get(url, '/dashboard', admin)).text()).toContain('id="orders-widget"');
    expect(await (await get(url, '/orders', admin)).text()).toContain('id="orders"');
    expect(await (await get(url, '/settings', admin)).text()).toContain('id="settings"');
  });

  it('counts side effects so tests can prove they were never triggered', async () => {
    const demo = await start();
    const admin = await signIn(demo.url, 'admin', 'admin-pass');
    expect(demo.stats.exports).toBe(0);
    await get(demo.url, '/api/exports/orders.csv', admin);
    expect(demo.stats.exports).toBe(1);
  });
});

describe('planted bugs', () => {
  it('down: every request returns 503', async () => {
    const { url } = await start(['down']);
    expect((await get(url, '/api/health')).status).toBe(503);
    expect((await get(url, '/login')).status).toBe(503);
  });

  it('orders-500, missing-404 and viewer-leak change the API answers', async () => {
    const { url } = await start(['orders-500', 'missing-404', 'viewer-leak']);
    const viewer = await signIn(url, 'viewer', 'viewer-pass');
    expect((await get(url, '/api/orders', viewer)).status).toBe(500);
    expect((await get(url, '/api/orders/nope', viewer)).status).toBe(500);
    expect((await get(url, '/api/settings', viewer)).status).toBe(200);
  });

  it('console-error and write-on-load add script to the Dashboard', async () => {
    const { url } = await start(['console-error', 'write-on-load']);
    const admin = await signIn(url, 'admin', 'admin-pass');
    const html = await (await get(url, '/dashboard', admin)).text();
    expect(html).toContain('widget.render()');
    expect(html).toContain("fetch('/api/page-views',{method:'POST'})");
  });

  it('parseBugs reads a comma list and rejects unknown names', () => {
    expect(parseBugs(undefined)).toEqual([]);
    expect(parseBugs(' orders-500, viewer-leak ')).toEqual(['orders-500', 'viewer-leak']);
    expect(() => parseBugs('orders-501')).toThrow(/Unknown demo bug "orders-501"/);
  });
});
