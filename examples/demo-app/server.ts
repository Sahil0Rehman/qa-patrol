/**
 * Demo app for QA Patrol: a tiny web app with sign-in, two roles, three pages, a JSON API
 * and planted bugs that can be switched on. It is the public test target for the bot.
 *
 * Users: admin / admin-pass and viewer / viewer-pass (demo only).
 */
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

export const BUGS = {
  down: 'every request returns 503 (environment unavailable)',
  'orders-500': 'GET /api/orders returns 500, so the Orders page and the Dashboard widget break',
  'missing-404': 'GET /api/orders/<unknown id> returns 500 instead of 404',
  'viewer-leak': 'the viewer role can read GET /api/settings (should get 403)',
  'console-error': 'the Dashboard page throws a script error',
  'slow-orders': 'GET /api/orders takes 3 seconds',
  'flaky-orders': 'GET /api/orders fails with 500 on every other call',
  'write-on-load': 'the Dashboard page sends a POST as soon as it opens',
} as const;

export type Bug = keyof typeof BUGS;
type Role = 'admin' | 'viewer';

export interface DemoOptions {
  bugs?: Bug[];
  users?: Record<string, { password: string; role: Role }>;
  version?: string;
}

/** Counters for side effects, so tests can prove the bot never triggers them. */
export interface DemoStats {
  exports: number;
  pageViews: number;
}

export function parseBugs(value: string | undefined): Bug[] {
  if (!value) return [];
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((name) => {
      if (!(name in BUGS)) {
        throw new Error(`Unknown demo bug "${name}". Known bugs: ${Object.keys(BUGS).join(', ')}`);
      }
      return name as Bug;
    });
}

const ORDERS = [
  { id: 'ord-1001', customer: 'Blue Heron Cafe', total: 120.5, status: 'paid' },
  { id: 'ord-1002', customer: 'Maple Street Books', total: 89.99, status: 'pending' },
  { id: 'ord-1003', customer: 'Quartz Bikes', total: 310, status: 'shipped' },
];

const SETTINGS = { retentionDays: 30, timezone: 'UTC', notifications: true };

const NAV: { path: string; label: string; adminOnly?: boolean }[] = [
  { path: '/dashboard', label: 'Dashboard' },
  { path: '/orders', label: 'Orders' },
  { path: '/settings', label: 'Settings', adminOnly: true },
];

const DEFAULT_USERS: Record<string, { password: string; role: Role }> = {
  admin: { password: 'admin-pass', role: 'admin' },
  viewer: { password: 'viewer-pass', role: 'viewer' },
};

export function createDemoApp(options: DemoOptions = {}): { server: Server; stats: DemoStats } {
  const bugs = new Set<Bug>(options.bugs ?? []);
  const users = options.users ?? DEFAULT_USERS;
  const version = options.version ?? '1.0.0';
  const sessions = new Map<string, { user: string; role: Role }>();
  const stats: DemoStats = { exports: 0, pageViews: 0 };
  let ordersCalls = 0;

  const server = createServer((req, res) => {
    handle(req, res).catch(() => {
      if (!res.headersSent) send(res, 500, 'text/plain; charset=utf-8', 'internal error');
      else res.end();
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://demo.invalid');
    const route = `${req.method} ${url.pathname}`;

    if (bugs.has('down')) return json(res, 503, { status: 'down' });
    if (route === 'GET /api/health') return json(res, 200, { status: 'ok' });
    if (route === 'GET /api/version') return json(res, 200, { version });
    if (route === 'GET /') return redirect(res, '/dashboard');
    if (route === 'GET /login') return html(res, 200, loginPage());
    if (route === 'POST /login') return signIn(req, res);
    if (route === 'POST /logout') {
      const sid = sessionId(req);
      if (sid) sessions.delete(sid);
      res.setHeader('set-cookie', 'demo_sid=; Path=/; Max-Age=0');
      return redirect(res, '/login');
    }

    const sid = sessionId(req);
    const session = sid ? sessions.get(sid) : undefined;
    if (url.pathname.startsWith('/api/')) {
      if (!session) return json(res, 401, { error: 'sign in first' });
      return api(req, res, url, session.role);
    }
    if (!session) return redirect(res, '/login');
    return page(res, url.pathname, session.user, session.role);
  }

  async function signIn(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const form = new URLSearchParams(await readBody(req));
    const name = form.get('username') ?? '';
    const user = users[name];
    if (!user || user.password !== (form.get('password') ?? '')) {
      return html(res, 401, loginPage('Invalid username or password'));
    }
    const sid = randomBytes(16).toString('hex');
    sessions.set(sid, { user: name, role: user.role });
    res.setHeader('set-cookie', `demo_sid=${sid}; Path=/; HttpOnly; SameSite=Lax`);
    return redirect(res, '/dashboard');
  }

  async function api(req: IncomingMessage, res: ServerResponse, url: URL, role: Role): Promise<void> {
    const route = `${req.method} ${url.pathname}`;

    if (route === 'GET /api/orders') {
      if (bugs.has('slow-orders')) await delay(3000);
      if (bugs.has('orders-500')) return json(res, 500, { error: 'internal error' });
      if (bugs.has('flaky-orders') && ++ordersCalls % 2 === 1) return json(res, 500, { error: 'temporary failure' });
      return json(res, 200, { items: ORDERS });
    }

    const orderMatch = /^\/api\/orders\/([^/]+)$/.exec(url.pathname);
    if (req.method === 'GET' && orderMatch) {
      const order = ORDERS.find((o) => o.id === decodeURIComponent(orderMatch[1] ?? ''));
      if (order) return json(res, 200, order);
      if (bugs.has('missing-404')) return json(res, 500, { error: 'internal error' });
      return json(res, 404, { error: 'not found' });
    }

    if (route === 'GET /api/settings') {
      if (role !== 'admin' && !bugs.has('viewer-leak')) return json(res, 403, { error: 'admins only' });
      return json(res, 200, SETTINGS);
    }

    // Side effects: the bot must never call these in read-only mode.
    if (route === 'GET /api/exports/orders.csv') {
      stats.exports++;
      const rows = ORDERS.map((o) => `${o.id},${o.customer},${o.total},${o.status}`);
      return send(res, 200, 'text/csv; charset=utf-8', ['id,customer,total,status', ...rows].join('\n'));
    }
    if (route === 'POST /api/page-views') {
      stats.pageViews++;
      res.writeHead(204).end();
      return;
    }

    return json(res, 404, { error: 'not found' });
  }

  function page(res: ServerResponse, pathname: string, user: string, role: Role): void {
    const nav = NAV.filter((n) => !n.adminOnly || role === 'admin');
    const view = (status: number, title: string, body: string, script = ''): void =>
      html(res, status, layout(title, user, nav, body, script));

    if (pathname === '/dashboard') {
      return view(
        200,
        'Dashboard',
        '<section id="orders-widget"><h2>Orders</h2><p class="value">Loading…</p></section>',
        dashboardScript(bugs),
      );
    }
    if (pathname === '/orders') {
      return view(
        200,
        'Orders',
        '<table id="orders"><thead><tr><th>Id</th><th>Customer</th><th>Total</th><th>Status</th></tr></thead><tbody></tbody></table>',
        ORDERS_SCRIPT,
      );
    }
    if (pathname === '/settings') {
      if (role !== 'admin') return view(403, 'Not allowed', '<p>You do not have access to this page.</p>');
      return view(200, 'Settings', '<dl id="settings"></dl>', SETTINGS_SCRIPT);
    }
    return view(404, 'Not found', '<p>Page not found.</p>');
  }

  return { server, stats };
}

export interface RunningDemoApp {
  url: string;
  stats: DemoStats;
  close(): Promise<void>;
}

/** Starts the demo app. Port 0 picks a free port. */
export async function startDemoApp(
  options: DemoOptions & { port?: number; host?: string } = {},
): Promise<RunningDemoApp> {
  const { server, stats } = createDemoApp(options);
  const host = options.host ?? '127.0.0.1';
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, host, () => resolve());
  });
  const { port } = server.address() as AddressInfo;
  const shownHost = host === '0.0.0.0' ? '127.0.0.1' : host;
  return {
    url: `http://${shownHost}:${port}`,
    stats,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

// ---------- HTML ----------

const STYLE = `body{font-family:system-ui,sans-serif;margin:0;color:#1d2433}
header{display:flex;gap:1rem;align-items:center;padding:.75rem 1.5rem;background:#0f3d2e;color:#fff}
header a{color:#fff}main{padding:1.5rem}table{border-collapse:collapse}td,th{border:1px solid #ccd;padding:.3rem .6rem}
.error{background:#fde8e8;border:1px solid #e0a0a0;padding:.75rem;margin-bottom:1rem}`;

const SHOW_ERROR = `function showError(){const d=document.createElement('div');d.setAttribute('role','alert');
d.className='error';d.textContent='Something went wrong';document.querySelector('main').prepend(d);}
function getJson(path){return fetch(path).then(r=>{if(!r.ok)throw new Error('HTTP '+r.status);return r.json();});}`;

function layout(title: string, user: string, nav: typeof NAV, body: string, script: string): string {
  const links = nav.map((n) => `<a href="${n.path}">${n.label}</a>`).join('');
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title} · Demo</title>
<style>${STYLE}</style></head><body><header><strong>Demo app</strong><nav>${links}</nav>
<span>Signed in as ${user}</span></header><main><h1>${title}</h1>${body}</main>
<script>${SHOW_ERROR}${script}</script></body></html>`;
}

function loginPage(error?: string): string {
  const message = error ? `<p role="alert" class="error">${error}</p>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Sign in · Demo</title>
<style>${STYLE}</style></head><body><main><h1>Sign in</h1>${message}
<form method="post" action="/login">
<p><label>Username <input id="username" name="username" autocomplete="username"></label></p>
<p><label>Password <input id="password" name="password" type="password" autocomplete="current-password"></label></p>
<p><button type="submit">Sign in</button></p></form></main></body></html>`;
}

function dashboardScript(bugs: Set<Bug>): string {
  let script = `getJson('/api/orders').then(d=>{document.querySelector('#orders-widget .value').textContent=
d.items.length+' orders';}).catch(showError);`;
  if (bugs.has('console-error')) script += `setTimeout(()=>{const widget=undefined;widget.render();},0);`;
  if (bugs.has('write-on-load')) script += `fetch('/api/page-views',{method:'POST'});`;
  return script;
}

const ORDERS_SCRIPT = `getJson('/api/orders').then(d=>{const tb=document.querySelector('#orders tbody');
for(const o of d.items){const tr=document.createElement('tr');
for(const v of [o.id,o.customer,o.total.toFixed(2),o.status]){const td=document.createElement('td');td.textContent=v;tr.append(td);}
tb.append(tr);}}).catch(showError);`;

const SETTINGS_SCRIPT = `getJson('/api/settings').then(s=>{const dl=document.querySelector('#settings');
for(const [k,v] of Object.entries(s)){const dt=document.createElement('dt');dt.textContent=k;
const dd=document.createElement('dd');dd.textContent=String(v);dl.append(dt,dd);}}).catch(showError);`;

// ---------- helpers ----------

function send(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store' }).end(body);
}

function json(res: ServerResponse, status: number, body: unknown): void {
  send(res, status, 'application/json; charset=utf-8', JSON.stringify(body));
}

function html(res: ServerResponse, status: number, body: string): void {
  send(res, status, 'text/html; charset=utf-8', body);
}

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(303, { location }).end();
}

function sessionId(req: IncomingMessage): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [name, value] = part.trim().split('=');
    if (name === 'demo_sid' && value) return value;
  }
  return undefined;
}

async function readBody(req: IncomingMessage, limit = 64 * 1024): Promise<string> {
  let body = '';
  for await (const chunk of req) {
    body += String(chunk);
    if (body.length > limit) throw new Error('request body too large');
  }
  return body;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
