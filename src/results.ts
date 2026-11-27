/** Process exit codes, also documented in the README. */
export const EXIT = {
  PASS: 0,
  FAILURES: 1,
  ENVIRONMENT_UNAVAILABLE: 2,
  CONFIG_ERROR: 3,
} as const;

export type CheckStatus = 'pass' | 'fail' | 'skip';

export type Suite = 'health' | 'signin' | 'page' | 'api' | 'flow' | 'signal';

/** See PLAN.md section 6.2. */
export type FailureKind =
  | 'http_5xx'
  | 'unreachable'
  | 'script_error'
  | 'timeout'
  | 'assertion'
  | 'contract'
  | 'error_banner';

/** What exactly went wrong, in a form triage can key and rank on. */
export type FailureCode =
  | 'health'
  | 'sign-in'
  | 'status'
  | 'no-answer'
  | 'not-loaded'
  | 'redirect-sign-in'
  | 'missing-element'
  | 'error-text'
  | 'script-error'
  | 'console-error'
  | 'write-on-load'
  | 'slow'
  | 'permission-leak'
  | 'refusal-status'
  | 'unknown-id';

export type Severity = 'S1' | 'S2' | 'S3' | 'S4';

export interface RequestInfo {
  method: string;
  /** Path or route template only, never the full URL, so reports stay free of hostnames. */
  path: string;
  status?: number;
}

export interface Failure {
  kind: FailureKind;
  code?: FailureCode;
  message: string;
  request?: RequestInfo;
}

export interface CheckResult {
  /** Stable id, for example "health", "page:orders:viewer" or "api:admin:GET /api/orders". */
  id: string;
  suite: Suite;
  role?: string;
  /** What was checked: a page path, an API route spec or a URL path. */
  target?: string;
  status: CheckStatus;
  /** Failed once, then passed on the retry. */
  flaky?: boolean;
  durationMs: number;
  attempts: number;
  detail: string;
  /** The failure that decides the check's outcome. */
  failure?: Failure;
  /** Everything else noticed during the check (more failing calls, script errors, blocked writes). */
  observations?: Failure[];
  /** Failure screenshot, relative to the run folder. */
  screenshot?: string;
}

export type Outcome = 'pass' | 'failures' | 'environment-unavailable';

/** What triage decided for one root cause in this run (PLAN.md 6.4 and 6.6). */
export type IssueAction =
  | 'filed'
  | 'commented'
  | 'known'
  | 'waiting'
  | 'over-cap'
  | 'suppressed'
  | 'report-only'
  | 'flaky'
  | 'not-filed';

export interface IssueSummary {
  key: string;
  keyHash: string;
  title: string;
  severity: Severity;
  action: IssueAction;
  note?: string;
  ticket?: { id: string; url?: string; status: 'open' | 'closed' | 'missing' };
  /** Ids of the failing checks in this run. */
  checks: string[];
  occurrences: number;
  consecutiveFailingRuns: number;
  firstSeen: string;
}

export interface RunReport {
  tool: { name: 'qa-patrol'; version: string };
  runId: string;
  target: string;
  mode: string;
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  outcome: Outcome;
  summary: { passed: number; failed: number; skipped: number };
  results: CheckResult[];
  /** Failures grouped by root cause, with what triage did about each (phase 2). */
  issues?: IssueSummary[];
  /** Comments added to tickets whose failure has stopped. */
  notes?: string[];
}

export function exitCodeFor(outcome: Outcome): number {
  if (outcome === 'pass') return EXIT.PASS;
  if (outcome === 'failures') return EXIT.FAILURES;
  return EXIT.ENVIRONMENT_UNAVAILABLE;
}
