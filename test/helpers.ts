import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach } from 'vitest';
import { startDemoApp, type Bug, type RunningDemoApp } from '../examples/demo-app/server.js';
import { loadProfile, profilePathFor } from '../src/config/load.js';
import type { Profile } from '../src/config/schema.js';
import type { CheckResult, RunReport } from '../src/results.js';
import { run, type RunOptions } from '../src/runner/run.js';

/** Registers per-test setup and returns a helper that runs the example target against the demo app. */
export function useDemoRuns() {
  let app: RunningDemoApp | undefined;
  let outDir = '';

  beforeEach(async () => {
    outDir = await mkdtemp(path.join(tmpdir(), 'qa-patrol-'));
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
    await rm(outDir, { recursive: true, force: true });
  });

  return async function runExample(
    bugs: Bug[] = [],
    tweak: (profile: Profile) => void = () => undefined,
    options: Partial<RunOptions> = {},
  ) {
    app = await startDemoApp({ bugs });
    const profile = await loadProfile(profilePathFor('example'));
    profile.baseUrl = app.url;
    tweak(profile);
    const lines: string[] = [];
    const result = await run(profile, { outDir, log: (line) => lines.push(line), signInRetryDelayMs: 0, ...options });
    const saved = JSON.parse(await readFile(result.reportPath, 'utf8')) as RunReport;
    const byId = (id: string): CheckResult | undefined => saved.results.find((r) => r.id === id);
    return { ...result, lines, saved, byId, stats: app.stats };
  };
}
