/** Process exit codes, also documented in the README. */
export const EXIT = {
  PASS: 0,
  FAILURES: 1,
  ENVIRONMENT_UNAVAILABLE: 2,
  CONFIG_ERROR: 3,
} as const;

export type CheckStatus = 'pass' | 'fail' | 'skip';

export type Suite = 'health' | 'page' | 'api' | 'flow' | 'signal';

/** See PLAN.md section 6.2. */
export type FailureKind =
  | 'http_5xx'
  | 'unreachable'
  | 'script_error'
  | 'timeout'
  | 'assertion'
  | 'contract'
  | 'error_banner';

export interface RequestInfo {
  method: string;
  /** Path only, never the full URL, so reports stay free of hostnames. */
  path: string;
  status?: number;
}

export interface Failure {
  kind: FailureKind;
  message: string;
  request?: RequestInfo;
}

export interface CheckResult {
  /** Stable id, for example "health" or "page:orders:viewer". */
  id: string;
  suite: Suite;
  status: CheckStatus;
  durationMs: number;
  attempts: number;
  detail: string;
  failure?: Failure;
}

export type Outcome = 'pass' | 'failures' | 'environment-unavailable';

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
}

export function exitCodeFor(outcome: Outcome): number {
  if (outcome === 'pass') return EXIT.PASS;
  if (outcome === 'failures') return EXIT.FAILURES;
  return EXIT.ENVIRONMENT_UNAVAILABLE;
}
