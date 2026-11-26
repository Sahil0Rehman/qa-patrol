import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { startDemoApp, type RunningDemoApp } from '../examples/demo-app/server.js';
import { loadProfile, profilePathFor } from '../src/config/load.js';
import { EXIT, type RunReport } from '../src/results.js';
import { run } from '../src/runner/run.js';

let app: RunningDemoApp | undefined;
let outDir: string;

beforeEach(async () => {
  outDir = await mkdtemp(path.join(tmpdir(), 'qa-patrol-'));
});

afterEach(async () => {
  await app?.close();
  app = undefined;
  await rm(outDir, { recursive: true, force: true });
});

async function runExample(bugs: ('down' | 'orders-500')[] = []) {
  app = await startDemoApp({ bugs });
  const profile = await loadProfile(profilePathFor('example'));
  profile.baseUrl = app.url;
  const lines: string[] = [];
  const result = await run(profile, { outDir, log: (line) => lines.push(line) });
  const saved = JSON.parse(await readFile(result.reportPath, 'utf8')) as RunReport;
  return { ...result, lines, saved };
}

describe('qa-patrol run', () => {
  it('passes against a healthy demo app and writes the report', async () => {
    const { exitCode, saved, reportPath, lines } = await runExample();
    expect(exitCode).toBe(EXIT.PASS);
    expect(saved.outcome).toBe('pass');
    expect(saved.target).toBe('example');
    expect(saved.summary).toEqual({ passed: 1, failed: 0, skipped: 0 });
    expect(reportPath.startsWith(path.join(outDir, 'runs', saved.runId))).toBe(true);
    expect(saved.runId).toMatch(/^\d{8}-\d{6}-[0-9a-f]{4}$/);
    expect(lines.at(-1)).toContain('Result: pass');
  });

  it('stops with exit code 2 when the environment is down', async () => {
    const { exitCode, saved, lines } = await runExample(['down']);
    expect(exitCode).toBe(EXIT.ENVIRONMENT_UNAVAILABLE);
    expect(saved.outcome).toBe('environment-unavailable');
    expect(saved.results[0]?.failure?.kind).toBe('http_5xx');
    expect(lines.at(-1)).toContain('environment unavailable');
  });

  it('never writes the base URL into the report', async () => {
    const { saved } = await runExample();
    expect(JSON.stringify(saved)).not.toContain('127.0.0.1');
  });
});
