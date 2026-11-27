import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { useDemoRuns } from './helpers.js';

const runExample = useDemoRuns();

describe('triage and ticket files, end to end', () => {
  it('files one ticket for a broken API after the second failing run', async () => {
    const first = await runExample(['orders-500']);
    expect(first.saved.issues?.[0]).toMatchObject({ severity: 'S2', action: 'waiting', key: 'GET /api/orders 500' });

    const second = await runExample(['orders-500']);
    const issue = second.saved.issues?.[0];
    expect(issue).toMatchObject({ action: 'filed', consecutiveFailingRuns: 2 });
    // 4 pages (2 per role) and 2 API checks share one root cause.
    expect(issue?.checks).toHaveLength(6);

    const dir = path.join(second.outDir, 'tickets', 'example');
    const files = await readdir(dir);
    expect(files).toHaveLength(1);
    const ticket = await readFile(path.join(dir, files[0] as string), 'utf8');
    expect(ticket).toContain('# [QA Patrol] Dashboard, Orders: GET /api/orders returns 500');
    expect(ticket).toContain('status: open');
    expect(ticket).toMatch(/Root-cause key: [0-9a-f]{10} \(GET \/api\/orders 500\)/);
    expect(await readFile(second.htmlPath, 'utf8')).toContain('Ticket filed');
  });

  it('marks a check that passes on the retry as flaky and files nothing', async () => {
    const { saved } = await runExample(['flaky-orders']);
    expect(saved.summary.failed).toBe(0);
    expect(saved.results.some((r) => r.flaky)).toBe(true);
    expect(saved.issues ?? []).toHaveLength(0);
  });
});
