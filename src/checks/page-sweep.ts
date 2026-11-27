import path from 'node:path';
import type { Browser, BrowserContext } from 'playwright';
import { captureHeaders, type RoleSession } from '../auth/sign-in.js';
import type { PageSpec, Profile } from '../config/schema.js';
import type { CheckResult, Failure, RequestInfo } from '../results.js';
import { describePending, trackNetwork } from '../util/network.js';
import { withRetry } from './retry.js';
import { routeMatcher } from '../util/routes.js';
import { firstLine, mapLimit, matchesOnly, pathOf, safeFileName, seconds } from '../util/text.js';

/** How browsers word a request that never got an answer (Chromium, Firefox, Safari). */
const BLOCKED_REQUEST_ERROR = /failed to fetch|networkerror|load failed|err_blocked_by_client|network request failed/i;

export interface SweepOptions {
  runDir: string;
  /** Only pages and routes whose id or path contains this text. */
  only?: string;
}

/** Page sweep (PLAN.md 5.2): every page, as every role allowed to see it. */
export async function sweepPages(
  browser: Browser,
  profile: Profile,
  sessions: RoleSession[],
  options: SweepOptions,
): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  for (const session of sessions) {
    const pages = profile.pages.filter(
      (p) => (!p.roles || p.roles.includes(session.role)) && matchesOnly(options.only, p.id, p.path),
    );
    if (pages.length === 0) continue;
    const context = await browser.newContext({ baseURL: profile.baseUrl, storageState: session.storageState });
    // Keep the role's API headers fresh: the app may renew its token while pages load.
    captureHeaders(context, profile.baseUrl, profile.auth?.captureHeaders ?? [], session.headers);
    try {
      results.push(
        ...(await mapLimit(pages, profile.limits.browsers, (spec) =>
          withRetry(() => checkPage(context, profile, session.role, spec, options)),
        )),
      );
    } finally {
      await context.close();
    }
  }
  return results;
}

async function checkPage(
  context: BrowserContext,
  profile: Profile,
  role: string,
  spec: PageSpec,
  options: SweepOptions,
): Promise<CheckResult> {
  const id = `page:${spec.id}:${role}`;
  const settings = profile.pageSweep;
  const origin = new URL(profile.baseUrl).origin;
  const sameOrigin = (url: string): boolean => {
    try {
      return new URL(url).origin === origin;
    } catch {
      return false;
    }
  };
  const allowWrite = routeMatcher(settings.allowWrites);
  const ignoreConsole = settings.ignoreConsole.map((r) => new RegExp(r, 'i'));
  const expectSelector = spec.expect ?? settings.defaultExpect;

  const failedCalls: RequestInfo[] = [];
  const scriptErrors: string[] = [];
  const consoleErrors: string[] = [];
  const blockedWrites: RequestInfo[] = [];

  const page = await context.newPage();
  const network = trackNetwork(page);
  page.on('response', (res) => {
    if (res.status() >= 500 && sameOrigin(res.url())) {
      failedCalls.push({ method: res.request().method(), path: pathOf(res.url()), status: res.status() });
    }
  });
  page.on('pageerror', (err) => scriptErrors.push(firstLine(err)));
  page.on('console', (msg) => {
    if (msg.type() !== 'error') return;
    const text = firstLine(msg.text());
    // Failed network calls are already caught above, with their status.
    if (/^Failed to load resource/i.test(text) || ignoreConsole.some((r) => r.test(text))) return;
    consoleErrors.push(text);
  });
  if (profile.mode === 'read-only') {
    await page.route('**/*', async (route) => {
      const req = route.request();
      const method = req.method();
      if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return route.fallback();
      const reqPath = pathOf(req.url());
      if (sameOrigin(req.url()) && allowWrite(method, reqPath)) return route.fallback();
      if (sameOrigin(req.url())) blockedWrites.push({ method, path: reqPath });
      return route.abort('blockedbyclient');
    });
  }

  const started = Date.now();
  let failure: Failure | undefined;
  let mainStatus: number | undefined;
  let missing = false;
  let readyMs = 0;
  let bodyText = '';
  let finalPath = spec.path;

  try {
    // Not "load": one stuck image or script must not hide what else the page does.
    const res = await page.goto(spec.path, { waitUntil: 'domcontentloaded', timeout: settings.timeoutMs });
    mainStatus = res?.status();
  } catch (err) {
    const message = firstLine(err);
    failure = /timeout/i.test(message)
      ? { kind: 'timeout', code: 'not-loaded', message: `${spec.path} did not load within ${seconds(settings.timeoutMs)}` }
      : { kind: 'unreachable', code: 'not-loaded', message: `${spec.path} could not be opened: ${message}` };
  }

  if (!failure) {
    await network.quiet(500, Math.min(10_000, settings.timeoutMs));
    if (expectSelector) {
      const remaining = Math.max(1_000, settings.timeoutMs - (Date.now() - started));
      missing = !(await page
        .locator(expectSelector)
        .first()
        .waitFor({ state: 'visible', timeout: remaining })
        .then(
          () => true,
          () => false,
        ));
    }
    readyMs = Date.now() - started;
    if (settings.settleMs > 0) await page.waitForTimeout(settings.settleMs);
    finalPath = pathOf(page.url());
    bodyText = (await page.locator('body').innerText({ timeout: 5_000 }).catch(() => '')).toLowerCase();
  } else {
    readyMs = Date.now() - started;
  }

  const banners = profile.errorTexts.filter((t) => bodyText.includes(t.toLowerCase()));
  const loginPath = profile.auth?.loginPath;
  // A blocked write makes the page's own request fail ("Failed to fetch"). That is our doing,
  // not a script bug, so those errors are kept as notes instead of failing the page.
  const causedByBlock = blockedWrites.length > 0 ? scriptErrors.filter((m) => BLOCKED_REQUEST_ERROR.test(m)) : [];
  scriptErrors.splice(0, scriptErrors.length, ...scriptErrors.filter((m) => !causedByBlock.includes(m)));
  if (!failure) {
    const firstCall = failedCalls[0];
    const firstWrite = blockedWrites[0];
    if (mainStatus !== undefined && mainStatus >= 500) {
      failure = {
        kind: 'http_5xx',
        code: 'status',
        message: `GET ${spec.path} returned ${mainStatus}`,
        request: { method: 'GET', path: spec.path, status: mainStatus },
      };
    } else if (loginPath && finalPath.startsWith(loginPath) && !spec.path.startsWith(loginPath)) {
      failure = { kind: 'assertion', code: 'redirect-sign-in', message: `sent back to sign-in (${finalPath}): the session was not accepted` };
    } else if (mainStatus !== undefined && mainStatus >= 400) {
      failure = {
        kind: 'assertion',
        code: 'status',
        message: `GET ${spec.path} returned ${mainStatus}`,
        request: { method: 'GET', path: spec.path, status: mainStatus },
      };
    } else if (firstCall) {
      failure = { kind: 'http_5xx', code: 'status', message: `${firstCall.method} ${firstCall.path} returned ${firstCall.status}`, request: firstCall };
    } else if (scriptErrors.length > 0) {
      failure = { kind: 'script_error', code: 'script-error', message: `script error: ${scriptErrors[0]}` };
    } else if (banners.length > 0) {
      failure = { kind: 'error_banner', code: 'error-text', message: `the page shows "${banners[0]}"` };
    } else if (firstWrite) {
      failure = {
        kind: 'contract',
        code: 'write-on-load',
        message: `the page sent ${firstWrite.method} ${firstWrite.path} while loading (blocked: read-only mode)`,
        request: firstWrite,
      };
    } else if (missing) {
      const stuck = describePending(network, origin, 1);
      failure = {
        kind: 'assertion',
        code: 'missing-element',
        message:
          `expected element ${expectSelector} did not appear` +
          (stuck.length > 0 ? ` (a request never finished: ${stuck[0]})` : ''),
      };
    } else if (consoleErrors.length > 0) {
      failure = { kind: 'script_error', code: 'console-error', message: `console error: ${consoleErrors[0]}` };
    } else if (readyMs > settings.budgetMs) {
      failure = { kind: 'timeout', code: 'slow', message: `ready after ${seconds(readyMs)} (budget ${seconds(settings.budgetMs)})` };
    }
  }

  const observations: Failure[] = [
    ...failedCalls.map((r): Failure => ({ kind: 'http_5xx', message: `${r.method} ${r.path} returned ${r.status}`, request: r })),
    ...scriptErrors.map((m): Failure => ({ kind: 'script_error', message: `script error: ${m}` })),
    ...banners.map((t): Failure => ({ kind: 'error_banner', message: `the page shows "${t}"` })),
    ...blockedWrites.map((r): Failure => ({ kind: 'contract', message: `blocked ${r.method} ${r.path}`, request: r })),
    ...causedByBlock.map((m): Failure => ({ kind: 'script_error', message: `after a blocked write: ${m}` })),
    ...consoleErrors.map((m): Failure => ({ kind: 'script_error', message: `console error: ${m}` })),
  ];

  if (failure) {
    for (const request of describePending(network, origin)) {
      observations.push({ kind: 'timeout', message: `never finished: ${request}` });
    }
  }

  let screenshot: string | undefined;
  if (failure) {
    const file = `screens/${safeFileName(id)}.png`;
    screenshot = await page
      .screenshot({
        path: path.join(options.runDir, file),
        mask: settings.screenshotMask.map((selector) => page.locator(selector)),
        timeout: 10_000,
      })
      .then(
        () => file,
        () => undefined,
      );
  }
  await page.close();

  return {
    id,
    suite: 'page',
    role,
    target: spec.path,
    status: failure ? 'fail' : 'pass',
    durationMs: readyMs,
    attempts: 1,
    detail: failure ? failure.message : `${spec.path} ready in ${seconds(readyMs)}`,
    ...(failure ? { failure } : {}),
    ...(observations.length > 0 ? { observations } : {}),
    ...(screenshot ? { screenshot } : {}),
  };
}
