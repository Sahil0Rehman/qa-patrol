import { realClock, type Clock } from './clock.js';

/** Spaces out the bot's own requests so it never adds noticeable load to the target. */
export class RateLimiter {
  private nextAt = 0;
  private readonly intervalMs: number;

  constructor(
    perSecond: number,
    private readonly clock: Clock = realClock,
  ) {
    this.intervalMs = 1000 / perSecond;
  }

  async wait(): Promise<void> {
    const now = this.clock.now();
    const at = Math.max(now, this.nextAt);
    this.nextAt = at + this.intervalMs;
    if (at > now) await this.clock.sleep(at - now);
  }
}
