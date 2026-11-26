import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RunReport } from '../results.js';

/** Writes <outDir>/runs/<runId>/report.json and returns its path. */
export async function writeReport(report: RunReport, outDir: string): Promise<string> {
  const dir = path.join(outDir, 'runs', report.runId);
  await mkdir(dir, { recursive: true });
  const file = path.join(dir, 'report.json');
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  return file;
}
