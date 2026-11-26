import type { Profile } from '../config/schema.js';
import { writeReport } from '../report/write.js';
import { exitCodeFor, type CheckResult, type Outcome, type RunReport } from '../results.js';
import { makeRunId } from '../util/run-id.js';
import { VERSION } from '../version.js';
import { checkHealth, realClock, type Clock } from './health.js';

export interface RunOptions {
  outDir: string;
  log?: (line: string) => void;
  clock?: Clock;
}

export interface RunResult {
  report: RunReport;
  reportPath: string;
  exitCode: number;
}

export async function run(profile: Profile, options: RunOptions): Promise<RunResult> {
  const log = options.log ?? ((line: string) => console.log(line));
  const clock = options.clock ?? realClock;
  const startedAt = new Date();
  const runId = makeRunId(startedAt);
  const results: CheckResult[] = [];

  log(`QA Patrol ${VERSION} · target "${profile.name}" · run ${runId}`);

  const health = await checkHealth({ baseUrl: profile.baseUrl, ...profile.health }, clock);
  results.push(health);
  log(formatResult(health));

  let outcome: Outcome;
  if (health.status === 'fail') {
    outcome = 'environment-unavailable';
  } else {
    // Phase 1 adds the sign-in, page sweep and API sweep suites here.
    outcome = results.some((r) => r.status === 'fail') ? 'failures' : 'pass';
  }

  const finishedAt = new Date();
  const report: RunReport = {
    tool: { name: 'qa-patrol', version: VERSION },
    runId,
    target: profile.name,
    mode: profile.mode,
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    outcome,
    summary: {
      passed: results.filter((r) => r.status === 'pass').length,
      failed: results.filter((r) => r.status === 'fail').length,
      skipped: results.filter((r) => r.status === 'skip').length,
    },
    results,
  };

  const reportPath = await writeReport(report, options.outDir);
  const { passed, failed, skipped } = report.summary;
  const label = outcome === 'environment-unavailable' ? 'environment unavailable, other checks skipped' : outcome;
  log(`Result: ${label} · ${passed} passed, ${failed} failed, ${skipped} skipped · ${reportPath}`);

  return { report, reportPath, exitCode: exitCodeFor(outcome) };
}

function formatResult(result: CheckResult): string {
  const status = result.status.toUpperCase().padEnd(4);
  return `  ${status}  ${result.id.padEnd(8)}  ${result.detail}`;
}
