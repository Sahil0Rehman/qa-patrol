// Runs Vitest from a folder path with an uppercase drive letter.
// On Windows, a lowercase one (c:\ instead of C:\, which some terminals start with) makes
// Vitest load its modules twice, and every suite fails with "failed to find the runner".
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const upperDrive = (p) => p.replace(/^[a-z]:/, (drive) => drive.toUpperCase());

const cli = upperDrive(fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url)));
const { status, error } = spawnSync(process.execPath, [cli, ...process.argv.slice(2)], {
  cwd: upperDrive(process.cwd()),
  stdio: 'inherit',
});

if (error) throw error;
process.exit(status ?? 1);
