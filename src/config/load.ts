import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'yaml';
import { z } from 'zod';
import { loadEnvFile } from '../util/env-file.js';
import { ProfileSchema, type Profile } from './schema.js';

/** A profile that cannot be found, read or validated. The message is meant for people. */
export class ProfileError extends Error {
  override name = 'ProfileError';
}

export interface LoadOptions {
  /** Overrides for the profile's `vars`, for example from `--var tenant=acme`. */
  vars?: Record<string, string>;
  /** Where the profile's envFile is loaded into (default: process.env). */
  env?: NodeJS.ProcessEnv;
}

/** targets/<name>/profile.yaml, relative to the given root (default: the current folder). */
export function profilePathFor(target: string, root = process.cwd()): string {
  if (!/^[a-z0-9][a-z0-9-]*$/i.test(target)) {
    throw new ProfileError(`Target name "${target}" may only contain letters, digits and dashes.`);
  }
  return path.join(root, 'targets', target, 'profile.yaml');
}

export async function loadProfile(file: string, options: LoadOptions = {}): Promise<Profile> {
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

  const vars = { ...result.data.vars, ...options.vars };
  const profile = applyVars(result.data, vars, file);
  profile.vars = vars;

  if (profile.envFile) loadEnvFile(path.resolve(path.dirname(file), profile.envFile), options.env);
  return profile;
}

const PLACEHOLDER = /\{([a-zA-Z][\w-]*)\}/g;

/** Replaces {name} in every string of the profile (except `vars` itself). Unknown names are an error. */
export function applyVars<T>(value: T, vars: Record<string, string>, file = 'profile'): T {
  const missing = new Set<string>();
  const walk = (v: unknown, key?: string): unknown => {
    if (key === 'vars') return v;
    if (typeof v === 'string') {
      return v.replace(PLACEHOLDER, (whole, name: string) => {
        const replacement = vars[name];
        if (replacement === undefined) missing.add(name);
        return replacement ?? whole;
      });
    }
    if (Array.isArray(v)) return v.map((item) => walk(item));
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, item]) => [k, walk(item, k)]));
    }
    return v;
  };
  const out = walk(value) as T;
  if (missing.size > 0) {
    const names = [...missing].map((n) => `{${n}}`).join(', ');
    throw new ProfileError(`Profile ${file} uses ${names} but vars does not define it (or pass --var name=value).`);
  }
  return out;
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
