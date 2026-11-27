import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { Browser } from 'playwright';
import { signInRole, type RoleSession } from '../auth/sign-in.js';
import { launchBrowser } from '../browser.js';
import { sweepApi } from '../checks/api-sweep.js';
import { sweepPages } from '../checks/page-sweep.js';
import type { Profile } from '../config/schema.js';
import { writeReport } from '../report/write.js';
import { exitCodeFor, type CheckResult, type IssueAction, type Outcome, type RunReport } from '../results.js';
import { loadState, saveState } from '../state/store.js';
import { createTracker } from '../trackers/index.js';
import { loadSuppressions } from '../triage/suppress.js';
import { triage } from '../triage/triage.js';
import { RateLimiter } from '../util/rate-limit.js';
import { makeRunId } from '../util/run-id.js';
import { VERSION } from '../version.js';
import { checkHealth, realClock, type Clock } from './health.js';

export type SweepName = 'pages' | 'api';
export const SWEEPS: readonly SweepName[] = ['pages', 'api'];

export interface RunOptions {
  outDir: string;
  log?: (line: string) => void;
  clock?: Clock;
  /** Sweeps after the health gate and sign-in (default: all). */
  suites?: readonly SweepName[];
  /** Only pages and API routes whose id or path contains this text. */
  only?: string;
  headed?: boolean;
  env?: NodeJS.ProcessEnv;
  signInRetryDelayMs?: number;
  /** Folder of the profile, for its suppress.yaml. */
  profileDir?: string;
  /** False writes no tickets or comments (default: on, unless QAP_FILING=off). */
  filing?: boolean;
  /** Clock for triage (tests move it to the next day). */
  now?: Date;
}

export interface RunResult {
  report: RunReport;
  reportPath: string;
  htmlPath: string;
  exitCode: number;
}

export async function run(profile: Profile, options: RunOptions): Promise<RunResult> {
  const log = options.log ?? ((line: string) => console.log(line));
  const clock = options.clock ?? realClock;
  const suites = options.suites ?? SWEEPS;
  const startedAt = new Date();
  const runId = makeRunId(startedAt);
  const runDir = path.join(options.outDir, 'runs', runId);
  await mkdir(path.join(runDir, 'screens'), { recursive: true });
  const results: CheckResult[] = [];

  log(`QA Patrol ${VERSION} · target "${profile.name}" · run ${runId}`);

  const health = await checkHealth({ baseUrl: profile.baseUrl, ...profile.health }, clock);
  results.push(health);
  log(formatResult(health));

  let outcome: Outcome;
  if (health.status === 'fail') {
    outcome = 'environment-unavailable';
  } else {
    const wantPages = suites.includes('pages') && profile.pages.length > 0;
    const wantApi = suites.includes('api') && profile.api.allow.length > 0;
    let signedIn = true;
    if (wantPages || wantApi) {
      const browser = await launchBrowser(options.headed);
      try {
        const sessions = await signInAll(browser, profile, runDir, results, log, options);
        signedIn = sessions.length > 0;
        if (signedIn && wantPages) {
          const pageResults = await sweepPages(browser, profile, sessions, { runDir, only: options.only });
          results.push(...pageResults);
          logSuite('Pages', pageResults, log);
        }
        if (signedIn && wantApi) {
          const limiter = new RateLimiter(profile.limits.requestsPerSecond, clock);
          const apiResults = await sweepApi(profile, sessions, { only: options.only, limiter });
          results.push(...apiResults);
          logSuite('API', apiResults, log);
        }
      } finally {
        await browser.close();
      }
    }
    // No role could sign in: the environment is unusable, like a failed health gate.
    outcome = !signedIn ? 'environment-unavailable' : results.some((r) => r.status === 'fail') ? 'failures' : 'pass';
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

  // Phase 2: group by root cause, update the run history, and file, comment or wait.
  const statePath = path.join(options.outDir, 'state', `${profile.name}.json`);
  const state = await loadState(statePath, profile.name);
  const choice = createTracker(profile, options.outDir);
  const suppressions = options.profileDir ? await loadSuppressions(path.join(options.profileDir, 'suppress.yaml')) : [];
  const triaged = await triage({
    report,
    state,
    ...(choice.tracker ? { tracker: choice.tracker } : {}),
    filing: options.filing ?? (options.env ?? process.env).QAP_FILING !== 'off',
    maxNewTickets: profile.limits.newTicketsPerRun,
    tags: choice.tags,
    suppressions,
    ...(options.now ? { now: options.now } : {}),
  });
  await saveState(statePath, state);
  report.issues = triaged.issues;
  report.notes = [...(choice.note ? [choice.note] : []), ...triaged.notes];
  logIssues(report, log);

  const paths = await writeReport(report, runDir);
  const { passed, failed, skipped } = report.summary;
  const label = outcome === 'environment-unavailable' ? 'environment unavailable, other checks skipped' : outcome;
  log(`Result: ${label} · ${passed} passed, ${failed} failed, ${skipped} skipped · ${paths.html}`);

  return { report, reportPath: paths.json, htmlPath: paths.html, exitCode: exitCodeFor(outcome) };
}

/** Signs in every role. With no role marked admin, the first role counts as the admin. */
async function signInAll(
  browser: Browser,
  profile: Profile,
  runDir: string,
  results: CheckResult[],
  log: (line: string) => void,
  options: RunOptions,
): Promise<RoleSession[]> {
  if (!profile.auth) return [{ role: 'anonymous', admin: false, headers: {} }];
  const roles = Object.entries(profile.auth.roles);
  const anyAdmin = roles.some(([, config]) => config.admin);
  const sessions: RoleSession[] = [];
  for (const [index, [role]] of roles.entries()) {
    const { result, session } = await signInRole(browser, profile, role, {
      runDir,
      env: options.env,
      retryDelayMs: options.signInRetryDelayMs,
    });
    results.push(result);
    log(formatResult(result));
    if (session) sessions.push(anyAdmin ? session : { ...session, admin: index === 0 });
  }
  return sessions;
}

function logSuite(title: string, results: CheckResult[], log: (line: string) => void): void {
  const failed = results.filter((r) => r.status === 'fail');
  const skipped = results.filter((r) => r.status === 'skip').length;
  const passed = results.length - failed.length - skipped;
  log(`${title}: ${results.length} checks · ${passed} passed · ${failed.length} failed${skipped ? ` · ${skipped} skipped` : ''}`);
  for (const result of failed) log(formatResult(result));
}

const ACTION_LABEL: Record<IssueAction, string> = {
  filed: 'filed',
  commented: 'seen again',
  known: 'known',
  waiting: 'waiting',
  'over-cap': 'over cap',
  suppressed: 'suppressed',
  'report-only': 'check?',
  flaky: 'flaky',
  'not-filed': 'not filed',
};

function logIssues(report: RunReport, log: (line: string) => void): void {
  const issues = report.issues ?? [];
  if (issues.length > 0) {
    const counts = new Map<string, number>();
    for (const issue of issues) counts.set(ACTION_LABEL[issue.action], (counts.get(ACTION_LABEL[issue.action]) ?? 0) + 1);
    log(`Triage: ${issues.length} issue(s) · ${[...counts].map(([label, n]) => `${n} ${label}`).join(' · ')}`);
    for (const issue of issues) {
      const ticket = issue.ticket ? ` -> ${issue.ticket.id}` : '';
      log(`  ${issue.severity}  ${ACTION_LABEL[issue.action].padEnd(10)}  ${issue.title.replace(/^\[QA Patrol\] /, '')}${ticket}`);
    }
  }
  for (const note of report.notes ?? []) log(`  note: ${note}`);
}

function formatResult(result: CheckResult): string {
  return `  ${result.status.toUpperCase().padEnd(4)}  ${result.id.padEnd(8)}  ${result.detail}`;
}
