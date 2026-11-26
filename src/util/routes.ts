export interface Route {
  method: string;
  path: string;
}

/** "GET /api/orders/:id" -> { method: "GET", path: "/api/orders/:id" } */
export function parseRoute(spec: string): Route {
  const [method = '', ...rest] = spec.trim().split(/\s+/);
  return { method: method.toUpperCase(), path: rest.join(' ') };
}

const escapeRegExp = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Matches "METHOD /path" patterns: the method may be "*", and "*" in the path matches anything, "/" included. */
export function routeMatcher(patterns: readonly string[]): (method: string, path: string) => boolean {
  const compiled = patterns.map((pattern) => {
    const { method, path } = parseRoute(pattern);
    return { method, re: new RegExp(`^${path.split('*').map(escapeRegExp).join('.*')}$`) };
  });
  return (method, path) =>
    compiled.some((c) => (c.method === '*' || c.method === method.toUpperCase()) && c.re.test(path));
}

const PARAM = /:([A-Za-z_]\w*)/g;

/** Parameter names in a route path: "/api/orders/:id" -> ["id"]. */
export function paramsOf(path: string): string[] {
  return [...path.matchAll(PARAM)].map((m) => m[1] ?? '');
}

export function fillParams(path: string, values: Record<string, string>): string {
  return path.replace(PARAM, (whole, name: string) =>
    values[name] === undefined ? whole : encodeURIComponent(values[name]),
  );
}

/** A value shaped like a real id that should not exist, for the "unknown id gives 4xx" contract check. */
export function unknownLike(value: string): string {
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)) {
    return '00000000-0000-4000-8000-000000000000';
  }
  if (/^\d+$/.test(value)) return '999999999';
  return 'qa-patrol-unknown-id';
}

/** Reads a value with a small path syntax, for example "items[0].id" or "data.data[0].id". */
export function pick(value: unknown, path: string): unknown {
  let current: unknown = value;
  for (const token of path.match(/[^.[\]]+|\[\d+\]/g) ?? []) {
    if (current === null || current === undefined || typeof current !== 'object') return undefined;
    const key = token.startsWith('[') ? Number(token.slice(1, -1)) : token;
    current = (current as Record<string | number, unknown>)[key];
  }
  return current;
}
