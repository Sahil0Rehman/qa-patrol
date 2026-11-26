import { describe, expect, it } from 'vitest';
import { EXIT } from '../src/results.js';
import { useDemoRuns } from './helpers.js';

const runExample = useDemoRuns();

describe('planted bugs are found', () => {
  it('a broken API on pages and in the API sweep, and a permission leak', async () => {
    const { exitCode, byId } = await runExample(['orders-500', 'viewer-leak']);
    expect(exitCode).toBe(EXIT.FAILURES);
    for (const role of ['admin', 'viewer']) {
      for (const page of ['dashboard', 'orders']) {
        expect(byId(`page:${page}:${role}`)?.failure).toMatchObject({
          kind: 'http_5xx',
          request: { method: 'GET', path: '/api/orders', status: 500 },
        });
      }
      expect(byId(`api:${role}:GET /api/orders`)?.failure?.kind).toBe('http_5xx');
      expect(byId(`api:${role}:GET /api/orders/:id`)?.status).toBe('skip');
    }
    expect(byId('page:settings:admin')?.status).toBe('pass');
    expect(byId('api:viewer:GET /api/settings')?.failure).toMatchObject({ kind: 'contract' });
    expect(byId('api:viewer:GET /api/settings')?.detail).toContain('permission leak');
    expect(byId('api:admin:GET /api/settings')?.status).toBe('pass');
  });

  it('a page that writes while loading (blocked), and an unknown id that gives 500', async () => {
    const { byId, stats } = await runExample(['write-on-load', 'missing-404']);
    const dashboard = byId('page:dashboard:admin');
    expect(dashboard?.failure).toMatchObject({ kind: 'contract', request: { method: 'POST', path: '/api/page-views' } });
    expect(dashboard?.screenshot).toBe('screens/page_dashboard_admin.png');
    // Read-only mode: the write never reached the app, not during sign-in and not during the sweep.
    expect(stats.pageViews).toBe(0);
    expect(byId('api:admin:GET /api/orders/:id')?.status).toBe('pass');
    expect(byId('api:admin:GET /api/orders/:id#unknown-id')?.failure).toMatchObject({
      kind: 'contract',
      request: { status: 500 },
    });
  });

  it('script errors', async () => {
    const { byId } = await runExample(['console-error']);
    expect(byId('page:dashboard:viewer')?.failure?.kind).toBe('script_error');
    expect(byId('page:dashboard:viewer')?.detail).toContain("reading 'render'");
    expect(byId('page:orders:viewer')?.status).toBe('pass');
  });

  it('slow API routes, against the budget', async () => {
    const { byId, saved } = await runExample(['slow-orders'], (p) => (p.api.budgetMs = 1_000), {
      suites: ['api'],
      only: 'GET /api/orders',
    });
    expect(byId('api:admin:GET /api/orders')?.failure?.kind).toBe('timeout');
    expect(saved.results.some((r) => r.suite === 'page')).toBe(false);
  });
});
