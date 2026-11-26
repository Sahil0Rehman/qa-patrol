/**
 * Starts the demo app.
 *   PORT       port to listen on (default 4510)
 *   HOST       interface to bind (default 127.0.0.1, use 0.0.0.0 in Docker)
 *   DEMO_BUGS  comma-separated planted bugs to switch on, for example "orders-500,viewer-leak"
 */
import { BUGS, parseBugs, startDemoApp } from './server.js';

const bugs = parseBugs(process.env.DEMO_BUGS);
const app = await startDemoApp({
  port: Number(process.env.PORT ?? 4510),
  host: process.env.HOST ?? '127.0.0.1',
  bugs,
  version: process.env.DEMO_VERSION,
});

console.log(`Demo app running on ${app.url} (users: admin/admin-pass, viewer/viewer-pass)`);
console.log(
  bugs.length > 0
    ? `Planted bugs on: ${bugs.map((b) => `${b} (${BUGS[b]})`).join('; ')}`
    : `No planted bugs on. Available: ${Object.keys(BUGS).join(', ')}`,
);

const stop = (): void => {
  void app.close().then(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
