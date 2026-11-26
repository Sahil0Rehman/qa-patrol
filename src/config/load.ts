import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { ProfileSchema, type Profile } from './schema.js';

/** A profile that cannot be found, read or validated. The message is meant for people. */
export class ProfileError extends Error {
  override name = 'ProfileError';
}

/** targets/<name>/profile.yaml, relative to the given root (default: the current folder). */
export function profilePathFor(target: string, root = process.cwd()): string {
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(target)) {
    throw new ProfileError(`Target name "${target}" may only contain letters, digits and dashes.`);
  }
  return path.join(root, 'targets', target, 'profile.yaml');
}

export async function loadProfile(file: string): Promise<Profile> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? String(err);
    throw new ProfileError(`Cannot read profile ${file} (${code}).`);
  }

  let raw: unknown;
  try {
    raw = parse(text);
  } catch (err) {
    throw new ProfileError(`Profile ${file} is not valid YAML: ${(err as Error).message}`);
  }

  const result = ProfileSchema.safeParse(raw);
  if (!result.success) {
    throw new ProfileError(`Profile ${file} is invalid:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

/** Names of the environment variables the profile needs that are not set. Values are never read. */
export function missingSecrets(profile: Profile, env: NodeJS.ProcessEnv = process.env): string[] {
  const names: string[] = [];
  for (const role of Object.values(profile.auth?.roles ?? {})) {
    names.push(role.userEnv, role.passwordEnv);
  }
  if (profile.tracker.type === 'azure-devops' && !profile.tracker.dryRun) {
    names.push(profile.tracker.tokenEnv);
  }
  return [...new Set(names)].filter((name) => !env[name]);
}
