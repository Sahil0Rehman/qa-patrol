import { z } from 'zod';

/**
 * Target profile schema. A profile describes one application under test.
 * Secrets are never stored here, only the names of the environment variables that hold them.
 */

const envName = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]*$/, 'must be an environment variable name such as QAP_ADMIN_USER');

const slug = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'use lowercase letters, digits and dashes');

const pathString = z.string().startsWith('/', 'must start with /');

/** Only reads are allowed in the API allowlist: the sweep must never change data. */
const readRoute = z
  .string()
  .regex(/^(GET|HEAD) \/\S*$/, 'must look like "GET /api/path" (only GET and HEAD are allowed)');

/** "METHOD /path" where METHOD may be * and the path may contain * wildcards. */
const routePattern = z
  .string()
  .regex(/^(\*|[A-Z]+) \/\S*$/, 'must look like "POST /api/search*" (METHOD or *, then a path; * matches anything)');

const regexString = z.string().refine((value) => {
  try {
    new RegExp(value);
    return true;
  } catch {
    return false;
  }
}, 'must be a valid regular expression');

const DEFAULT_HEALTH = { timeoutMs: 10_000, retryForMs: 300_000, retryEveryMs: 15_000 };

const healthObject = z.strictObject({
  path: pathString,
  timeoutMs: z.number().int().positive().default(DEFAULT_HEALTH.timeoutMs),
  retryForMs: z.number().int().nonnegative().default(DEFAULT_HEALTH.retryForMs),
  retryEveryMs: z.number().int().positive().default(DEFAULT_HEALTH.retryEveryMs),
});

const role = z.strictObject({
  userEnv: envName,
  passwordEnv: envName,
  /** Admin roles may call `api.adminOnly` routes; other roles must be refused. */
  admin: z.boolean().default(false),
});

const DEFAULT_FIELDS = {
  username: 'input[name="username"], input[type="email"], #username',
  password: 'input[type="password"]',
  submit: 'button[type="submit"]',
};

const fileTracker = z.strictObject({
  type: z.literal('file'),
  /** Relative to the output folder; tickets go to <out>/<dir>/<target>/. */
  dir: z.string().min(1).default('tickets'),
});

const azureDevOpsTracker = z.strictObject({
  type: z.literal('azure-devops'),
  organization: z.string().min(1),
  project: z.string().min(1),
  workItemType: z.string().min(1).default('Bug'),
  areaPath: z.string().min(1).optional(),
  iterationPath: z.string().min(1).optional(),
  tags: z.array(z.string().min(1)).default(['qa-patrol', 'ai-triage']),
  tokenEnv: envName,
  dryRun: z.boolean().default(true),
});

const DEFAULT_PAGE_SWEEP = {
  timeoutMs: 30_000,
  budgetMs: 10_000,
  settleMs: 1_500,
  ignoreConsole: [] as string[],
  allowWrites: [] as string[],
  screenshotMask: [] as string[],
};

const CLOUD_PROVIDERS = new Set(['anthropic', 'openai']);

export const ProfileSchema = z
  .strictObject({
    name: slug,
    baseUrl: z.url({ protocol: /^https?$/ }),
    /** Loaded before the run; variables already set in the environment win. Relative to the profile. */
    envFile: z.string().min(1).optional(),
    /** Values for {placeholders} anywhere in the profile, for example {tenant}. */
    vars: z.record(z.string().regex(/^[a-zA-Z][\w-]*$/, 'use letters, digits, _ and -'), z.string()).default({}),
    health: z.union([pathString.transform((path) => ({ path, ...DEFAULT_HEALTH })), healthObject]),
    mode: z.enum(['read-only', 'sandbox']).default('read-only'),
    sandbox: z.strictObject({ tenant: z.string().min(1) }).optional(),
    deploy: z
      .strictObject({
        versionUrl: pathString.optional(),
        watchWebBuild: z.boolean().default(false),
      })
      .optional(),
    auth: z
      .strictObject({
        type: z.literal('form').default('form'),
        loginPath: pathString.default('/login'),
        fields: z
          .strictObject({
            username: z.string().min(1).default(DEFAULT_FIELDS.username),
            password: z.string().min(1).default(DEFAULT_FIELDS.password),
            submit: z.string().min(1).default(DEFAULT_FIELDS.submit),
          })
          .default(DEFAULT_FIELDS),
        /** A selector that appears once signed in. Without it, sign-in counts as done when the URL leaves loginPath. */
        successSelector: z.string().min(1).optional(),
        /** Request headers the app sends to its own API (for example a bearer token) that the API sweep reuses. */
        captureHeaders: z.array(z.string().min(1)).default(['authorization']),
        timeoutMs: z.number().int().positive().default(30_000),
        roles: z
          .record(slug, role)
          .refine((roles) => Object.keys(roles).length > 0, 'add at least one role'),
      })
      .optional(),
    pages: z
      .array(
        z.strictObject({
          id: slug,
          path: pathString,
          expect: z.string().min(1).optional(),
          roles: z.array(slug).optional(),
        }),
      )
      .default([]),
    errorTexts: z.array(z.string().min(1)).default([]),
    pageSweep: z
      .strictObject({
        /** Navigation plus waiting for the expected element. */
        timeoutMs: z.number().int().positive().default(DEFAULT_PAGE_SWEEP.timeoutMs),
        /** A page that takes longer than this to be ready counts as slow. */
        budgetMs: z.number().int().positive().default(DEFAULT_PAGE_SWEEP.budgetMs),
        /** Extra quiet time after the page is ready, to catch late API calls and errors. */
        settleMs: z.number().int().nonnegative().default(DEFAULT_PAGE_SWEEP.settleMs),
        /** Used for pages without their own `expect`. */
        defaultExpect: z.string().min(1).optional(),
        /** Console errors matching these regular expressions are ignored. */
        ignoreConsole: z.array(regexString).default([]),
        /** Writes a page may send while loading in read-only mode, for example "POST /api/search*". */
        allowWrites: z.array(routePattern).default([]),
        /** Selectors covered in failure screenshots. */
        screenshotMask: z.array(z.string().min(1)).default([]),
      })
      .default(DEFAULT_PAGE_SWEEP),
    api: z
      .strictObject({
        allow: z.array(readRoute).default([]),
        params: z
          .record(z.string().min(1), z.strictObject({ from: readRoute, path: z.string().min(1) }))
          .default({}),
        deny: z.array(routePattern).default([]),
        adminOnly: z.array(readRoute).default([]),
        /** A route slower than this fails as slow. */
        budgetMs: z.number().int().positive().default(5_000),
      })
      .default({ allow: [], params: {}, deny: [], adminOnly: [], budgetMs: 5_000 }),
    limits: z
      .strictObject({
        requestsPerSecond: z.number().positive().max(50).default(3),
        browsers: z.number().int().min(1).max(4).default(1),
        newTicketsPerRun: z.number().int().min(0).default(5),
      })
      .default({ requestsPerSecond: 3, browsers: 1, newTicketsPerRun: 5 }),
    tracker: z
      .discriminatedUnion('type', [fileTracker, azureDevOpsTracker])
      .default({ type: 'file', dir: 'tickets' }),
    writer: z
      .strictObject({
        provider: z.enum(['none', 'local', 'anthropic', 'openai']).default('none'),
        cloudAllowed: z.boolean().default(false),
        dailyTokenCap: z.number().int().nonnegative().default(20_000),
      })
      .default({ provider: 'none', cloudAllowed: false, dailyTokenCap: 20_000 }),
  })
  .superRefine((profile, ctx) => {
    if (profile.mode === 'sandbox' && !profile.sandbox) {
      ctx.addIssue({ code: 'custom', path: ['sandbox'], message: 'mode "sandbox" needs sandbox.tenant' });
    }

    const roles = new Set(Object.keys(profile.auth?.roles ?? {}));
    const pageIds = new Set<string>();
    profile.pages.forEach((page, i) => {
      if (pageIds.has(page.id)) {
        ctx.addIssue({ code: 'custom', path: ['pages', i, 'id'], message: `duplicate page id "${page.id}"` });
      }
      pageIds.add(page.id);
      for (const r of page.roles ?? []) {
        if (!roles.has(r)) {
          ctx.addIssue({ code: 'custom', path: ['pages', i, 'roles'], message: `unknown role "${r}"` });
        }
      }
    });

    for (const [name, source] of Object.entries(profile.api.params)) {
      if (source.from.includes('/:')) {
        ctx.addIssue({
          code: 'custom',
          path: ['api', 'params', name, 'from'],
          message: 'the route that supplies a parameter must not need parameters itself',
        });
      }
    }

    if (CLOUD_PROVIDERS.has(profile.writer.provider) && !profile.writer.cloudAllowed) {
      ctx.addIssue({
        code: 'custom',
        path: ['writer', 'cloudAllowed'],
        message: `"${profile.writer.provider}" is a cloud model: set cloudAllowed: true to allow it for this target`,
      });
    }
  });

export type Profile = z.output<typeof ProfileSchema>;
export type PageSpec = Profile['pages'][number];
