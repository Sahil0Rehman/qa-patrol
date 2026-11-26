import { describe, expect, it } from 'vitest';
import { loadProfile, missingSecrets, profilePathFor, ProfileError } from '../src/config/load.js';
import { ProfileSchema } from '../src/config/schema.js';

const minimal = { name: 'x', baseUrl: 'https://qa.example.com', health: '/health' };

function issues(input: unknown): string {
  const result = ProfileSchema.safeParse(input);
  expect(result.success).toBe(false);
  return result.success ? '' : JSON.stringify(result.error.issues);
}

describe('target profile', () => {
  it('loads the public example profile', async () => {
    const profile = await loadProfile(profilePathFor('example'));
    expect(profile.name).toBe('example');
    expect(profile.mode).toBe('read-only');
    expect(profile.health.path).toBe('/api/health');
    expect(profile.tracker).toEqual({ type: 'file', dir: 'out/tickets' });
    expect(profile.pages.map((p) => p.id)).toEqual(['dashboard', 'orders', 'settings']);
  });

  it('fills safe defaults for a minimal profile', () => {
    const profile = ProfileSchema.parse(minimal);
    expect(profile.health).toEqual({ path: '/health', timeoutMs: 10_000, retryForMs: 300_000, retryEveryMs: 15_000 });
    expect(profile.mode).toBe('read-only');
    expect(profile.limits).toEqual({ requestsPerSecond: 3, browsers: 1, newTicketsPerRun: 5 });
    expect(profile.writer).toEqual({ provider: 'none', cloudAllowed: false, dailyTokenCap: 20_000 });
    expect(profile.tracker.type).toBe('file');
  });

  it('keeps an Azure DevOps tracker in dry-run mode unless told otherwise', () => {
    const profile = ProfileSchema.parse({
      ...minimal,
      tracker: { type: 'azure-devops', organization: 'org', project: 'proj', tokenEnv: 'QAP_ADO_TOKEN' },
    });
    expect(profile.tracker).toMatchObject({ dryRun: true, workItemType: 'Bug', tags: ['qa-patrol', 'ai-triage'] });
  });

  it('only allows reads in the API allowlist', () => {
    expect(issues({ ...minimal, api: { allow: ['POST /api/orders'] } })).toContain('only GET and HEAD');
    expect(issues({ ...minimal, api: { allow: ['DELETE /api/orders/:id'] } })).toContain('only GET and HEAD');
  });

  it('rejects unknown keys, so typos do not pass silently', () => {
    expect(issues({ ...minimal, pagez: [] })).toContain('pagez');
  });

  it('rejects non-http base URLs', () => {
    issues({ ...minimal, baseUrl: 'ftp://qa.example.com' });
  });

  it('needs a sandbox tenant in sandbox mode', () => {
    expect(issues({ ...minimal, mode: 'sandbox' })).toContain('sandbox.tenant');
  });

  it('refuses a cloud AI provider unless the target allows cloud use', () => {
    expect(issues({ ...minimal, writer: { provider: 'anthropic' } })).toContain('cloudAllowed');
    expect(ProfileSchema.parse({ ...minimal, writer: { provider: 'local' } }).writer.provider).toBe('local');
    expect(
      ProfileSchema.parse({ ...minimal, writer: { provider: 'openai', cloudAllowed: true } }).writer.provider,
    ).toBe('openai');
  });

  it('rejects pages that name an unknown role or repeat an id', () => {
    const auth = { roles: { admin: { userEnv: 'A_USER', passwordEnv: 'A_PASS' } } };
    expect(issues({ ...minimal, auth, pages: [{ id: 'a', path: '/a', roles: ['viewer'] }] })).toContain(
      'unknown role',
    );
    expect(
      issues({ ...minimal, pages: [{ id: 'a', path: '/a' }, { id: 'a', path: '/b' }] }),
    ).toContain('duplicate page id');
  });

  it('only accepts environment variable names for secrets', () => {
    const auth = { roles: { admin: { userEnv: 'admin', passwordEnv: 'hunter2' } } };
    expect(issues({ ...minimal, auth })).toContain('environment variable name');
  });

  it('lists missing secrets by name, never by value', async () => {
    const profile = await loadProfile(profilePathFor('example'));
    expect(missingSecrets(profile, {})).toEqual([
      'QAP_EXAMPLE_ADMIN_USER',
      'QAP_EXAMPLE_ADMIN_PASSWORD',
      'QAP_EXAMPLE_VIEWER_USER',
      'QAP_EXAMPLE_VIEWER_PASSWORD',
    ]);
    expect(missingSecrets(profile, { QAP_EXAMPLE_ADMIN_USER: 'a', QAP_EXAMPLE_ADMIN_PASSWORD: 'b' })).toEqual([
      'QAP_EXAMPLE_VIEWER_USER',
      'QAP_EXAMPLE_VIEWER_PASSWORD',
    ]);
  });

  it('gives readable errors for missing files and odd target names', async () => {
    await expect(loadProfile('targets/does-not-exist/profile.yaml')).rejects.toThrow(ProfileError);
    expect(() => profilePathFor('../secrets')).toThrow(ProfileError);
  });
});
