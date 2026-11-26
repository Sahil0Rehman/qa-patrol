import { randomBytes } from 'node:crypto';

/** Sortable, readable run id in UTC, for example 20261126-093000-a1b2. */
export function makeRunId(date = new Date()): string {
  const stamp = date.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  return `${stamp}-${randomBytes(2).toString('hex')}`;
}
