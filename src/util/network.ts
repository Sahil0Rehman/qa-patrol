import type { Page, Request } from 'playwright';

export interface NetworkTracker {
  /** Resolves true once no request has been in flight for `quietMs`, or false after `timeoutMs`. */
  quiet(quietMs: number, timeoutMs: number): Promise<boolean>;
  /** Requests still waiting for an answer, oldest first. */
  pending(): { method: string; url: string }[];
}

/**
 * Tracks a page's requests from now on. A request counts as done as soon as its response headers
 * arrive. Pages often never read the body of an error response (they check `!res.ok` and stop),
 * and Chromium then keeps the request open, so Playwright's "networkidle" would never fire.
 */
export function trackNetwork(page: Page): NetworkTracker {
  const inFlight = new Set<Request>();
  let lastChange = Date.now();
  const done = (req: Request): void => {
    if (inFlight.delete(req)) lastChange = Date.now();
  };
  page.on('request', (req) => {
    inFlight.add(req);
    lastChange = Date.now();
  });
  page.on('response', (res) => done(res.request()));
  page.on('requestfailed', done);
  page.on('requestfinished', done);

  return {
    async quiet(quietMs, timeoutMs) {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (inFlight.size === 0 && Date.now() - lastChange >= quietMs) return true;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      return false;
    },
    pending() {
      return [...inFlight].map((req) => ({ method: req.method(), url: req.url() }));
    },
  };
}

/** "GET /a.js" for up to `max` pending same-origin requests, for failure messages. */
export function describePending(tracker: NetworkTracker, origin: string, max = 5): string[] {
  return tracker
    .pending()
    .filter((r) => {
      try {
        return new URL(r.url).origin === origin;
      } catch {
        return false;
      }
    })
    .slice(0, max)
    .map((r) => `${r.method} ${new URL(r.url).pathname}`);
}
