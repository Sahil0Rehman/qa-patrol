import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { EXIT } from '../src/results.js';
import { useDemoRuns } from './helpers.js';

const runExample = useDemoRuns();

describe('qa-patrol run against the demo app', () => {
  it('passes a healthy app: health, sign-in, pages and API', async () => {
    const { exitCode, saved, lines, htmlPath, stats } = await runExample();
    expect(exitCode).toBe(EXIT.PASS);
    expect(saved.outcome).toBe('pass');
    // health 1 + sign-in 2 + pages (3 admin, 2 viewer) + API 4 per role
    expect(saved.summary).toEqual({ passed: 16, failed: 0, skipped: 0 });
    expect(saved.runId).toMatch(/^\d{8}-\d{6}-[0-9a-f]{4}$/);
    expect(lines.at(-1)).toContain('Result: pass');
    expect(await readFile(htmlPath, 'utf8')).toContain('QA Patrol · example');
    expect(stats).toEqual({ exports: 0, pageViews: 0 });
  });

  it('stops with exit code 2 when the environment is down', async () => {
    const { exitCode, saved, lines } = await runExample(['down']);
    expect(exitCode).toBe(EXIT.ENVIRONMENT_UNAVAILABLE);
    expect(saved.outcome).toBe('environment-unavailable');
    expect(saved.results).toHaveLength(1);
    expect(saved.results[0]?.failure?.kind).toBe('http_5xx');
    expect(lines.at(-1)).toContain('environment unavailable');
  });

  it('stops at once when sign-in is refused (no retry), and treats that as unavailable', async () => {
    const env = {
      QAP_EXAMPLE_ADMIN_USER: 'admin',
      QAP_EXAMPLE_ADMIN_PASSWORD: 'wrong',
      QAP_EXAMPLE_VIEWER_USER: 'viewer',
      QAP_EXAMPLE_VIEWER_PASSWORD: 'wrong',
    };
    const { exitCode, byId, saved } = await runExample([], () => undefined, { env });
    expect(exitCode).toBe(EXIT.ENVIRONMENT_UNAVAILABLE);
    expect(byId('signin:admin')?.detail).toContain('sign-in refused: the page says "Invalid username or password"');
    expect(byId('signin:admin')?.attempts).toBe(1);
    expect(byId('signin:admin')?.durationMs).toBeLessThan(10_000);
    expect(saved.results.some((r) => r.suite === 'page')).toBe(false);
  });

  it('never writes the base URL into the report', async () => {
    const { saved } = await runExample(['orders-500']);
    expect(JSON.stringify(saved)).not.toContain('127.0.0.1');
  });
});
