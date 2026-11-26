/** The first line of an error or message, without terminal colour codes, at most 300 characters. */
export function firstLine(value: unknown): string {
  const text = value instanceof Error ? value.message : String(value);
  const plain = text.replace(/\u001b\[[0-9;]*m/g, '');
  return (plain.split('\n')[0] ?? '').trim().slice(0, 300);
}

/** Only the path of a URL: reports never carry hostnames or query strings. */
export function pathOf(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

export function safeFileName(id: string): string {
  return id.replace(/[^a-z0-9._-]+/gi, '_').slice(0, 120);
}

/** For --only: true when no filter is set or any value contains the text (case-insensitive). */
export function matchesOnly(only: string | undefined, ...values: string[]): boolean {
  if (!only) return true;
  const needle = only.toLowerCase();
  return values.some((v) => v.toLowerCase().includes(needle));
}

export function seconds(ms: number): string {
  return `${(ms / 1000).toFixed(1)} s`;
}

/** Runs fn over items with at most `limit` at a time, keeping the input order in the output. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return results;
}
