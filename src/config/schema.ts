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

const DEFAULT_HEALTH = { timeoutMs: 10_000, retryForMs: 300_000, retryEveryMs: 15_000 };

const healthObject = z.strictObject({
  path: pathString,
  timeoutMs: z.number().int().positive().default(DEFAULT_HEALTH.timeoutMs),
  retryForMs: z.number().int().nonnegative().default(DEFAULT_HEALTH.retryForMs),
  retryEveryMs: z.number().int().positive().default(DEFAULT_HEALTH.retryEveryMs),
});

const role = z.strictObject({ userEnv: envName, passwordEnv: envName });

const fileTracker = z.strictObject({
  type: z.literal('file'),
  dir: z.string().min(1).default('out/tickets'),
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

const CLOUD_PROVIDERS = new Set(['anthropic', 'openai']);

export const ProfileSchema = z
  .strictObject({
    name: slug,
    baseUrl: z.url({ protocol: /^https?$/ }),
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
        type: z.enum(['form', 'token']).default('form'),
        loginPath: pathString.default('/login'),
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
    api: z
      .strictObject({
        allow: z.array(readRoute).default([]),
        params: z
          .record(z.string().min(1), z.strictObject({ from: readRoute, path: z.string().min(1) }))
          .default({}),
        deny: z.array(z.string().min(1)).default([]),
        adminOnly: z.array(readRoute).default([]),
      })
      .default({ allow: [], params: {}, deny: [], adminOnly: [] }),
    limits: z
      .strictObject({
        requestsPerSecond: z.number().positive().max(50).default(3),
        browsers: z.number().int().min(1).max(4).default(1),
        newTicketsPerRun: z.number().int().min(0).default(5),
      })
      .default({ requestsPerSecond: 3, browsers: 1, newTicketsPerRun: 5 }),
    tracker: z
      .discriminatedUnion('type', [fileTracker, azureDevOpsTracker])
      .default({ type: 'file', dir: 'out/tickets' }),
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

    if (CLOUD_PROVIDERS.has(profile.writer.provider) && !profile.writer.cloudAllowed) {
      ctx.addIssue({
        code: 'custom',
        path: ['writer', 'cloudAllowed'],
        message: `"${profile.writer.provider}" is a cloud model: set cloudAllowed: true to allow it for this target`,
      });
    }
  });

export type Profile = z.output<typeof ProfileSchema>;
