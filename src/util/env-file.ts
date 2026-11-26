import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

/**
 * Loads KEY=value lines from a .env-style file. Variables already set in the environment win,
 * so a value exported in the shell always beats the file. Returns the names it set.
 */
export function loadEnvFile(file: string, env: NodeJS.ProcessEnv = process.env): string[] {
  if (!existsSync(file)) return [];
  const set: string[] = [];
  for (const [name, value] of Object.entries(parseEnv(readFileSync(file, 'utf8')))) {
    if (env[name] === undefined && value !== undefined) {
      env[name] = value;
      set.push(name);
    }
  }
  return set;
}
