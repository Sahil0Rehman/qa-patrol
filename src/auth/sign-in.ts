import path from 'node:path';
import type { Browser, BrowserContext, Page } from 'playwright';
import type { Profile } from '../config/schema.js';
import type { CheckResult } from '../results.js';
import { describePending, trackNetwork } from '../util/network.js';
import { routeMatcher } from '../util/routes.js';
import { firstLine, pathOf, safeFileName, seconds } from '../util/text.js';

export type StorageState = Awaited<ReturnType<BrowserContext['storageState']>>;
type Auth = NonNullable<Profile['auth']>;

/** What a signed-in role carries into the sweeps. */
export interface RoleSession {
  role: string;
  admin: boolean;
  /** Cookies and local storage after sign-in (undefined for an anonymous run). */
  storageState?: StorageState;
  /** Headers the app sends to its own API (for example a bearer token); refreshed as pages load. */
  headers: Record<string, string>;
}

/**
 * Copies the named headers from every request the app makes to its own origin into `into`,
 * so the API sweep can call the API the same way the browser does. Other origins are ignored.
 */
export function captureHeaders(
  context: BrowserContext,
  baseUrl: string,
  names: readonly string[],
  into: Record<string, string>,
): void {
  if (names.length === 0) return;
  const origin = new URL(baseUrl).origin;
  const wanted = names.map((n) => n.toLowerCase());
  context.on('request', (req) => {
    let url: URL;
    try {
      url = new URL(req.url());
    } catch {
      return;
    }
    if (url.origin !== origin) return;
    req
      .allHeaders()
      .then((all) => {
        for (const name of wanted) {
          const value = all[name];
          if (value) into[name] = value;
        }
      })
      .catch(() => undefined);
  });
}

export interface SignInOptions {
  runDir: string;
  env?: NodeJS.ProcessEnv;
  /** Pause before the one retry (tests set 0). */
  retryDelayMs?: number;
}

type Outcome = { kind: 'ok' } | { kind: 'refused'; text: string } | { kind: 'timeout' };

/**
 * Signs one role in through the real login form. If the app refuses the login (a new error
 * message appears), it stops at once: retrying wrong credentials could lock the account.
 * Only a timeout gets one retry.
 */
export async function signInRole(
  browser: Browser,
  profile: Profile,
  role: string,
  options: SignInOptions,
): Promise<{ result: CheckResult; session?: RoleSession }> {
  const auth = profile.auth;
  const roleConfig = auth?.roles[role];
  const id = `signin:${role}`;
  if (!auth || !roleConfig) throw new Error(`No auth settings for role "${role}"`);

  const env = options.env ?? process.env;
  const user = env[roleConfig.userEnv];
  const password = env[roleConfig.passwordEnv];
  if (!user || !password) {
    return { result: failed(id, role, 0, 1, `environment variables ${roleConfig.userEnv} and ${roleConfig.passwordEnv} must be set`) };
  }

  const started = Date.now();
  for (let attempt = 1; attempt <= 2; attempt++) {
    const context = await browser.newContext({ baseURL: profile.baseUrl });
    const headers: Record<string, string> = {};
    captureHeaders(context, profile.baseUrl, auth.captureHeaders, headers);
    const page = await context.newPage();
    const network = trackNetwork(page);
    if (profile.mode === 'read-only') await guardWrites(page, profile);

    let outcome: Outcome = { kind: 'timeout' };
    let error = '';
    try {
      // Not "load": one stuck image or script must not stop sign-in. fill() waits for the field.
      await page.goto(auth.loginPath, { waitUntil: 'domcontentloaded', timeout: auth.timeoutMs });
      await page.locator(auth.fields.username).first().fill(user, { timeout: auth.timeoutMs });
      await page.locator(auth.fields.password).first().fill(password, { timeout: auth.timeoutMs });
      const alertsBefore = new Set(await alertTexts(page));
      await page.locator(auth.fields.submit).first().click({ timeout: auth.timeoutMs });
      outcome = await waitForOutcome(page, auth, alertsBefore);
    } catch (err) {
      error = firstLine(err);
    }

    if (outcome.kind === 'ok') {
      // Let the landing page make its first API calls, so headers like a bearer token get captured.
      await network.quiet(500, 5_000);
      const storageState = await context.storageState();
      await context.close();
      const durationMs = Date.now() - started;
      return {
        result: { id, suite: 'signin', role, status: 'pass', durationMs, attempts: attempt, detail: `signed in (${seconds(durationMs)})` },
        session: { role, admin: roleConfig.admin, storageState, headers },
      };
    }

    const last = outcome.kind === 'refused' || attempt === 2;
    let message: string;
    if (outcome.kind === 'refused') {
      message = `sign-in refused: the page says "${firstLine(outcome.text).slice(0, 160)}" (not retried, to avoid locking the account)`;
    } else {
      const stuck = describePending(network, new URL(profile.baseUrl).origin, 3);
      message =
        `sign-in did not finish: still on ${pathOf(page.url())} after ${seconds(auth.timeoutMs)}` +
        (stuck.length > 0 ? `; requests that never finished: ${stuck.join(', ')}` : '') +
        ` (a second step such as an emailed code, or a page that did not load)` +
        (error ? `. ${error}` : '');
    }

    let screenshot: string | undefined;
    if (last) {
      const file = `screens/${safeFileName(id)}.png`;
      screenshot = await page
        .screenshot({ path: path.join(options.runDir, file), mask: [page.locator(auth.fields.username)] })
        .then(
          () => file,
          () => undefined,
        );
    }
    await context.close();
    if (last) return { result: { ...failed(id, role, Date.now() - started, attempt, message), ...(screenshot ? { screenshot } : {}) } };
    await new Promise((resolve) => setTimeout(resolve, options.retryDelayMs ?? 3_000));
  }
  throw new Error('unreachable');
}

/** Waits until the app signs us in, or shows a new error message, or the time runs out. */
async function waitForOutcome(page: Page, auth: Auth, alertsBefore: Set<string>): Promise<Outcome> {
  const deadline = Date.now() + auth.timeoutMs;
  while (Date.now() < deadline) {
    const onLoginPage = pathOf(page.url()).startsWith(auth.loginPath);
    const signedIn = auth.successSelector
      ? await page.locator(auth.successSelector).first().isVisible().catch(() => false)
      : !onLoginPage;
    if (signedIn) return { kind: 'ok' };
    if (onLoginPage) {
      const fresh = (await alertTexts(page)).find((text) => !alertsBefore.has(text));
      if (fresh) return { kind: 'refused', text: fresh };
    }
    await page.waitForTimeout(200);
  }
  return { kind: 'timeout' };
}

async function alertTexts(page: Page): Promise<string[]> {
  const texts = await page.getByRole('alert').allInnerTexts().catch(() => [] as string[]);
  return texts.map((t) => t.trim()).filter(Boolean);
}

/**
 * Read-only mode during sign-in: the login itself may write (it is sent from the sign-in page),
 * but the page the app lands on afterwards may not, unless pageSweep.allowWrites says so.
 */
async function guardWrites(page: Page, profile: Profile): Promise<void> {
  const origin = new URL(profile.baseUrl).origin;
  const loginPath = profile.auth?.loginPath ?? '/';
  const allowWrite = routeMatcher(profile.pageSweep.allowWrites);
  await page.route('**/*', async (route) => {
    const req = route.request();
    const method = req.method();
    if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return route.fallback();
    let sameOrigin = false;
    try {
      sameOrigin = new URL(req.url()).origin === origin;
    } catch {
      // not a URL we can judge: treat it as another origin
    }
    let fromLoginPage = false;
    try {
      fromLoginPage = pathOf(req.frame().url()).startsWith(loginPath);
    } catch {
      // requests from service workers have no frame
    }
    if (sameOrigin && (fromLoginPage || allowWrite(method, pathOf(req.url())))) return route.fallback();
    return route.abort('blockedbyclient');
  });
}

function failed(id: string, role: string, durationMs: number, attempts: number, message: string): CheckResult {
  return {
    id,
    suite: 'signin',
    role,
    status: 'fail',
    durationMs,
    attempts,
    detail: message,
    failure: { kind: 'assertion', code: 'sign-in', message },
  };
}
