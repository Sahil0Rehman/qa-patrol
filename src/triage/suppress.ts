import { readFile } from 'node:fs/promises';
import { parse } from 'yaml';
import { z } from 'zod';
import { ProfileError } from '../config/load.js';

const SuppressionSchema = z.array(
  z.strictObject({
    /** A root-cause key hash (as in tickets) or the full key text. */
    key: z.string().min(1),
    until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD'),
    reason: z.string().min(1),
  }),
);

export type Suppression = z.output<typeof SuppressionSchema>[number];

/** Known issues that must not be filed until a date (PLAN.md 6.6). A missing file means none. */
export async function loadSuppressions(file: string): Promise<Suppression[]> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return [];
  }
  const result = SuppressionSchema.safeParse(parse(text) ?? []);
  if (!result.success) throw new ProfileError(`Suppression file ${file} is invalid:\n${z.prettifyError(result.error)}`);
  return result.data;
}

export function findSuppression(list: Suppression[], key: string, keyHash: string, today: string): Suppression | undefined {
  return list.find((s) => (s.key === keyHash || s.key === key) && s.until >= today);
}
