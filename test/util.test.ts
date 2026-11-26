import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { applyVars, ProfileError } from '../src/config/load.js';
import type { Clock } from '../src/util/clock.js';
import { loadEnvFile } from '../src/util/env-file.js';
import { RateLimiter } from '../src/util/rate-limit.js';
import { fillParams, paramsOf, parseRoute, pick, routeMatcher, unknownLike } from '../src/util/routes.js';
import { firstLine, mapLimit, matchesOnly } from '../src/util/text.js';

describe('routes', () => {
  it('parses "METHOD /path"', () => {
    expect(parseRoute('get /api/orders/:id')).toEqual({ method: 'GET', path: '/api/orders/:id' });
  });

  it('matches patterns with * in the method and the path', () => {
    const match = routeMatcher(['GET /api/exports/*', '* /api/admin/*', 'POST /api/search']);
    expect(match('GET', '/api/exports/orders.csv')).toBe(true);
    expect(match('GET', '/api/exports/a/b.csv')).toBe(true);
    expect(match('DELETE', '/api/admin/users/1')).toBe(true);
    expect(match('POST', '/api/search')).toBe(true);
    expect(match('POST', '/api/search/x')).toBe(false);
    expect(match('GET', '/api/orders')).toBe(false);
  });

  it('finds and fills parameters', () => {
    expect(paramsOf('/api/a/:id/b/:sub_id')).toEqual(['id', 'sub_id']);
    expect(fillParams('/api/a/:id', { id: 'x y' })).toBe('/api/a/x%20y');
    expect(fillParams('/api/a/:id', {})).toBe('/api/a/:id');
  });

  it('makes unknown ids shaped like the real ones', () => {
    expect(unknownLike('0190f5a2-1b2c-7d3e-8f40-123456789abc')).toBe('00000000-0000-4000-8000-000000000000');
    expect(unknownLike('42')).toBe('999999999');
    expect(unknownLike('ord-1001')).toBe('qa-patrol-unknown-id');
  });

  it('picks values by path', () => {
    const body = { items: [{ id: 'a' }], data: { data: [{ id: 7 }] } };
    expect(pick(body, 'items[0].id')).toBe('a');
    expect(pick(body, 'data.data[0].id')).toBe(7);
    expect(pick(body, 'items[3].id')).toBeUndefined();
    expect(pick(undefined, 'items[0].id')).toBeUndefined();
  });
});

describe('helpers', () => {
  it('rate limiter spaces calls evenly', async () => {
    let t = 0;
    const sleeps: number[] = [];
    const clock: Clock = { now: () => t, sleep: async (ms) => { sleeps.push(ms); t += ms; } };
    const limiter = new RateLimiter(4, clock);
    for (let i = 0; i < 4; i++) await limiter.wait();
    expect(sleeps).toEqual([250, 250, 250]);
  });

  it('mapLimit keeps order and respects the limit', async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimit([1, 2, 3, 4, 5], 2, async (n) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return n * 10;
    });
    expect(out).toEqual([10, 20, 30, 40, 50]);
    expect(peak).toBe(2);
  });

  it('firstLine strips colour codes and keeps one line', () => {
    expect(firstLine(new Error('\u001b[31mboom\u001b[39m\nstack'))).toBe('boom');
  });

  it('matchesOnly filters case-insensitively', () => {
    expect(matchesOnly(undefined, 'x')).toBe(true);
    expect(matchesOnly('ORDERS', 'page', '/orders')).toBe(true);
    expect(matchesOnly('alerts', 'page', '/orders')).toBe(false);
  });

  it('env files never override variables that are already set', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'qa-patrol-env-'));
    try {
      const file = path.join(dir, '.env');
      await writeFile(file, '# comment\nA=from-file\nB="quoted value"\n');
      const env: NodeJS.ProcessEnv = { A: 'from-shell' };
      expect(loadEnvFile(file, env)).toEqual(['B']);
      expect(env).toEqual({ A: 'from-shell', B: 'quoted value' });
      expect(loadEnvFile(path.join(dir, 'missing.env'), env)).toEqual([]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('applies {vars} everywhere except vars itself, and rejects unknown ones', () => {
    const profile = { vars: { tenant: '{tenant}' }, pages: [{ path: '/{tenant}/findings' }], auth: { loginPath: '/{tenant}/sign-in' } };
    expect(applyVars(profile, { tenant: 'acme' })).toEqual({
      vars: { tenant: '{tenant}' },
      pages: [{ path: '/acme/findings' }],
      auth: { loginPath: '/acme/sign-in' },
    });
    expect(() => applyVars({ path: '/{nope}/x' }, {})).toThrow(ProfileError);
  });
});
