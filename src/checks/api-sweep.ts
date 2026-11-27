import { request, type APIRequestContext } from 'playwright';
import type { RoleSession } from '../auth/sign-in.js';
import type { Profile } from '../config/schema.js';
import type { CheckResult, Failure } from '../results.js';
import type { RateLimiter } from '../util/rate-limit.js';
import { fillParams, paramsOf, parseRoute, pick, routeMatcher, unknownLike } from '../util/routes.js';
import { withRetry } from './retry.js';
import { firstLine, matchesOnly, seconds } from '../util/text.js';

export interface ApiSweepOptions {
  only?: string;
  limiter: RateLimiter;
}

type Expectation = 'ok' | 'refused' | 'client-error';

/** API read sweep (PLAN.md 5.3): every allowlisted GET route, as every role. */
export async function sweepApi(profile: Profile, sessions: RoleSession[], options: ApiSweepOptions): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const denied = routeMatcher(profile.api.deny);
  const adminOnly = new Set(profile.api.adminOnly);
  const routes: string[] = [];
  for (const spec of profile.api.allow) {
    if (!matchesOnly(options.only, spec)) continue;
    const { method, path } = parseRoute(spec);
    if (denied(method, path)) {
      results.push({ id: `api:${spec}`, suite: 'api', target: spec, status: 'skip', durationMs: 0, attempts: 0, detail: 'matches api.deny, never called' });
    } else {
      routes.push(spec);
    }
  }
  if (routes.length === 0) return results;

  for (const session of sessions) {
    const api = await request.newContext({
      baseURL: profile.baseUrl,
      storageState: session.storageState,
      extraHTTPHeaders: session.headers,
    });
    const params = new ParamResolver(api, profile, options.limiter);
    try {
      for (const spec of routes) {
        results.push(...(await checkRoute(api, profile, session, spec, adminOnly.has(spec), params, options.limiter)));
      }
    } finally {
      await api.dispose();
    }
  }
  return results;
}

async function checkRoute(
  api: APIRequestContext,
  profile: Profile,
  session: RoleSession,
  spec: string,
  isAdminOnly: boolean,
  params: ParamResolver,
  limiter: RateLimiter,
): Promise<CheckResult[]> {
  const id = `api:${session.role}:${spec}`;
  const route = parseRoute(spec);
  const names = paramsOf(route.path);
  const values: Record<string, string> = {};
  for (const name of names) {
    const value = await params.get(name);
    if (value === undefined) {
      return [
        {
          id,
          suite: 'api',
          role: session.role,
          status: 'skip',
          durationMs: 0,
          attempts: 0,
          detail: `no value for :${name} (set api.params.${name}, or its list was empty)`,
        },
      ];
    }
    values[name] = value;
  }

  const expectation: Expectation = isAdminOnly && !session.admin ? 'refused' : 'ok';
  const budget = profile.api.budgetMs;
  const realPath = fillParams(route.path, values);
  const results = [
    await withRetry(() => call(api, id, session.role, spec, route.method, route.path, realPath, expectation, budget, limiter)),
  ];
  if (names.length > 0) {
    const unknown = fillParams(route.path, Object.fromEntries(names.map((n) => [n, unknownLike(values[n] ?? '')])));
    results.push(
      await withRetry(() => call(api, `${id}#unknown-id`, session.role, spec, route.method, route.path, unknown, 'client-error', budget, limiter)),
    );
  }
  return results;
}

async function call(
  api: APIRequestContext,
  id: string,
  role: string,
  spec: string,
  method: string,
  template: string,
  realPath: string,
  expectation: Expectation,
  budgetMs: number,
  limiter: RateLimiter,
): Promise<CheckResult> {
  await limiter.wait();
  const started = Date.now();
  let status: number;
  try {
    const res = await api.fetch(realPath, {
      method,
      failOnStatusCode: false,
      maxRedirects: 0,
      timeout: Math.max(budgetMs * 3, 15_000),
    });
    status = res.status();
    await res.dispose();
  } catch (err) {
    const message = firstLine(err);
    const failure: Failure = /timeout/i.test(message)
      ? { kind: 'timeout', code: 'no-answer', message: `${method} ${template} did not answer in time`, request: { method, path: template } }
      : { kind: 'unreachable', code: 'no-answer', message: `${method} ${template} failed: ${message}`, request: { method, path: template } };
    return { id, suite: 'api', role, target: spec, status: 'fail', durationMs: Date.now() - started, attempts: 1, detail: failure.message, failure };
  }

  const durationMs = Date.now() - started;
  const request = { method, path: template, status };
  const done = (failure?: Failure, passDetail?: string): CheckResult => ({
    id,
    suite: 'api',
    role,
    target: spec,
    status: failure ? 'fail' : 'pass',
    durationMs,
    attempts: 1,
    detail: failure ? failure.message : (passDetail ?? `${status} in ${durationMs} ms`),
    ...(failure ? { failure } : {}),
  });

  if (expectation === 'refused') {
    if (status === 401 || status === 403 || status === 404) return done(undefined, `refused as expected (${status})`);
    if (status >= 500) return done({ kind: 'http_5xx', code: 'status', message: `${method} ${template} returned ${status}`, request });
    if (status < 300) {
      return done({ kind: 'contract', code: 'permission-leak', message: `permission leak: role "${role}" got ${status} on an admin-only route`, request });
    }
    return done({ kind: 'contract', code: 'refusal-status', message: `expected 403 for role "${role}", got ${status}`, request });
  }

  if (expectation === 'client-error') {
    if (status >= 400 && status < 500) return done(undefined, `unknown id refused (${status})`);
    return done({ kind: 'contract', code: 'unknown-id', message: `${method} ${template} with an unknown id returned ${status}, expected 404`, request });
  }

  if (status >= 500) return done({ kind: 'http_5xx', code: 'status', message: `${method} ${template} returned ${status}`, request });
  if (status >= 400) return done({ kind: 'assertion', code: 'status', message: `${method} ${template} returned ${status}`, request });
  if (durationMs > budgetMs) {
    return done({ kind: 'timeout', code: 'slow', message: `${method} ${template} took ${seconds(durationMs)} (budget ${seconds(budgetMs)})`, request });
  }
  return done();
}

/** Fills route parameters from list routes (`api.params`), once per role. Response bodies are never kept. */
class ParamResolver {
  private readonly cache = new Map<string, Promise<string | undefined>>();

  constructor(
    private readonly api: APIRequestContext,
    private readonly profile: Profile,
    private readonly limiter: RateLimiter,
  ) {}

  get(name: string): Promise<string | undefined> {
    let value = this.cache.get(name);
    if (!value) {
      value = this.resolve(name);
      this.cache.set(name, value);
    }
    return value;
  }

  private async resolve(name: string): Promise<string | undefined> {
    const source = this.profile.api.params[name];
    if (!source) return undefined;
    const { method, path } = parseRoute(source.from);
    await this.limiter.wait();
    try {
      const res = await this.api.fetch(path, { method, failOnStatusCode: false, maxRedirects: 0 });
      const body: unknown = res.ok() ? await res.json() : undefined;
      await res.dispose();
      const value = pick(body, source.path);
      return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
    } catch {
      return undefined;
    }
  }
}
