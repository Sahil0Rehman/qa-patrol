import type { CheckResult, Failure } from '../results.js';

export interface HealthOptions {
  baseUrl: string;
  path: string;
  timeoutMs: number;
  /** Keep retrying a failing health check for this long before giving up (0 = one attempt). */
  retryForMs: number;
  retryEveryMs: number;
}

/** Injectable for tests, so retry windows don't need real waiting. */
export interface Clock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export const realClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

/**
 * Health gate (PLAN.md 5.1): the app must answer its health URL with 2xx.
 * A failing gate is retried for `retryForMs`; if it never recovers, the run stops
 * and is reported as "environment unavailable" instead of as many separate failures.
 */
export async function checkHealth(options: HealthOptions, clock: Clock = realClock): Promise<CheckResult> {
  const url = new URL(options.path, options.baseUrl);
  const started = clock.now();
  let attempts = 0;
  let failure: Failure;

  for (;;) {
    attempts++;
    const attemptStarted = clock.now();
    try {
      const res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(options.timeoutMs) });
      await res.body?.cancel();
      if (res.ok) {
        return {
          id: 'health',
          suite: 'health',
          status: 'pass',
          durationMs: clock.now() - started,
          attempts,
          detail: `GET ${options.path} ${res.status} (${clock.now() - attemptStarted} ms)`,
        };
      }
      failure = {
        kind: res.status >= 500 ? 'http_5xx' : 'assertion',
        message: `GET ${options.path} returned ${res.status}`,
        request: { method: 'GET', path: options.path, status: res.status },
      };
    } catch (err) {
      const timedOut = err instanceof Error && err.name === 'TimeoutError';
      failure = {
        kind: timedOut ? 'timeout' : 'unreachable',
        message: timedOut
          ? `GET ${options.path} timed out after ${options.timeoutMs} ms`
          : `GET ${options.path} failed: ${reasonOf(err)}`,
        request: { method: 'GET', path: options.path },
      };
    }

    if (clock.now() - started + options.retryEveryMs > options.retryForMs) break;
    await clock.sleep(options.retryEveryMs);
  }

  const seconds = Math.round((clock.now() - started) / 1000);
  return {
    id: 'health',
    suite: 'health',
    status: 'fail',
    durationMs: clock.now() - started,
    attempts,
    detail: `${failure.message} (${attempts} ${attempts === 1 ? 'attempt' : 'attempts'} over ${seconds} s)`,
    failure,
  };
}

/** fetch() hides the real reason (ECONNREFUSED, ENOTFOUND, ...) in `cause`. */
function reasonOf(err: unknown): string {
  const cause = (err as { cause?: { code?: string; message?: string } }).cause;
  return cause?.code ?? cause?.message ?? (err instanceof Error ? err.message : String(err));
}
