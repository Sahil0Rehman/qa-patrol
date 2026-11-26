import { createRequire } from 'node:module';

// Works from src/ (tsx) and dist/ (built): both sit one level below package.json.
const require = createRequire(import.meta.url);

export const VERSION: string = (require('../package.json') as { version: string }).version;
