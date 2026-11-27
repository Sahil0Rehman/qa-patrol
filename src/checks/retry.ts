import type { CheckResult } from '../results.js';

/**
 * PLAN.md 6.1: a failed check gets one fresh attempt. Passing on the retry makes it flaky
 * (reported, never filed); failing again keeps the second attempt's evidence.
 */
export async function withRetry(check: () => Promise<CheckResult>): Promise<CheckResult> {
  const first = await check();
  if (first.status !== 'fail') return first;
  const second = await check();
  if (second.status === 'pass') {
    return { ...second, attempts: 2, flaky: true, detail: `passed on retry (first attempt: ${first.detail})` };
  }
  return { ...second, attempts: 2 };
}
