#!/usr/bin/env node
import { Command, CommanderError, InvalidArgumentError } from 'commander';
import { loadProfile, missingSecrets, profilePathFor, ProfileError } from './config/load.js';
import { EXIT } from './results.js';
import { run } from './runner/run.js';
import { VERSION } from './version.js';

interface TargetOptions {
  target?: string;
  profile?: string;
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
  .option('-o, --out <dir>', 'output folder', 'out')
  .action(async (options: TargetOptions & { baseUrl?: string; out: string }) => {
    const profile = await loadProfile(profileFile(options));
    if (options.baseUrl) profile.baseUrl = options.baseUrl;
    const { exitCode } = await run(profile, { outDir: options.out });
    process.exitCode = exitCode;
  });

program
  .command('validate')
  .description('check a target profile without running anything')
  .option('-t, --target <name>', 'target name: reads targets/<name>/profile.yaml')
  .option('-p, --profile <file>', 'profile file to use instead of a target folder')
  .action(async (options: TargetOptions) => {
    const file = profileFile(options);
    const profile = await loadProfile(file);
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
