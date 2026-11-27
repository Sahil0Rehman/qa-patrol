#!/usr/bin/env node
import path from 'node:path';
import { Command, CommanderError, InvalidArgumentError } from 'commander';
import { loadProfile, missingSecrets, profilePathFor, ProfileError } from './config/load.js';
import { EXIT } from './results.js';
import { run, SWEEPS, type SweepName } from './runner/run.js';
import { VERSION } from './version.js';

interface TargetOptions {
  target?: string;
  profile?: string;
  var: Record<string, string>;
}

function parseHttpUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new InvalidArgumentError('expected an http(s) URL');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new InvalidArgumentError('expected an http(s) URL');
  }
  return value;
}

function collectVar(value: string, previous: Record<string, string>): Record<string, string> {
  const match = /^([a-zA-Z][\w-]*)=(.*)$/.exec(value);
  if (!match) throw new InvalidArgumentError('expected name=value, for example tenant=acme');
  return { ...previous, [match[1] as string]: match[2] as string };
}

/** "pages,api"; "health" alone runs only the health gate, which always runs anyway. */
function parseSuites(value: string): SweepName[] {
  const names = value.split(',').map((s) => s.trim()).filter(Boolean);
  for (const name of names) {
    if (name !== 'health' && !SWEEPS.includes(name as SweepName)) {
      throw new InvalidArgumentError(`unknown suite "${name}" (use health, ${SWEEPS.join(', ')})`);
    }
  }
  return names.filter((name): name is SweepName => name !== 'health');
}

function profileFile(options: TargetOptions): string {
  if (options.profile) return options.profile;
  if (options.target) return profilePathFor(options.target);
  throw new ProfileError('Give a target with --target <name> or a profile file with --profile <file>.');
}

const program = new Command()
  .name('qa-patrol')
  .description('Tests a live web app (UI and API), triages failures and files bug tickets.')
  .version(VERSION)
  // Throw instead of exiting, so usage errors get our exit code 3 (1 means "failures found").
  .exitOverride();

program
  .command('run')
  .description('run the checks for one target')
  .option('-t, --target <name>', 'target name: reads targets/<name>/profile.yaml')
  .option('-p, --profile <file>', 'profile file to use instead of a target folder')
  .option('--base-url <url>', 'override the base URL from the profile', parseHttpUrl)
  .option('--var <name=value>', 'set a profile variable, for example tenant=acme (repeatable)', collectVar, {})
  .option('--suite <names>', `what to run after the health gate, comma-separated: ${SWEEPS.join(',')}, or health for the gate alone`, parseSuites)
  .option('--only <text>', 'only pages and API routes whose id or path contains this text')
  .option('--headed', 'show the browser window')
  .option('--no-tickets', 'decide what to file, but write no tickets or comments (same as QAP_FILING=off)')
  .option('-o, --out <dir>', 'output folder', 'out')
  .action(
    async (
      options: TargetOptions & {
        baseUrl?: string;
        suite?: SweepName[];
        only?: string;
        headed?: boolean;
        tickets: boolean;
        out: string;
      },
    ) => {
      const file = profileFile(options);
      const profile = await loadProfile(file, { vars: options.var });
      if (options.baseUrl) profile.baseUrl = options.baseUrl;
      const { exitCode } = await run(profile, {
        outDir: options.out,
        suites: options.suite,
        only: options.only,
        headed: options.headed,
        profileDir: path.dirname(file),
        ...(options.tickets === false ? { filing: false } : {}),
      });
      process.exitCode = exitCode;
    },
  );

program
  .command('validate')
  .description('check a target profile without running anything')
  .option('-t, --target <name>', 'target name: reads targets/<name>/profile.yaml')
  .option('-p, --profile <file>', 'profile file to use instead of a target folder')
  .option('--var <name=value>', 'set a profile variable, for example tenant=acme (repeatable)', collectVar, {})
  .action(async (options: TargetOptions) => {
    const file = profileFile(options);
    const profile = await loadProfile(file, { vars: options.var });
    console.log(
      `Profile ${file} is valid: target "${profile.name}", ${profile.pages.length} pages, ` +
        `${profile.api.allow.length} API routes, mode ${profile.mode}.`,
    );
    const missing = missingSecrets(profile);
    if (missing.length > 0) console.log(`Environment variables not set yet: ${missing.join(', ')}`);
  });

program.parseAsync().catch((err: unknown) => {
  if (err instanceof CommanderError) {
    // Commander has already printed the message. --help and --version end with exit code 0.
    process.exitCode = err.exitCode === 0 ? 0 : EXIT.CONFIG_ERROR;
    return;
  }
  console.error(err instanceof ProfileError ? err.message : err);
  process.exitCode = EXIT.CONFIG_ERROR;
});
