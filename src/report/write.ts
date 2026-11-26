import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { RunReport } from '../results.js';
import { renderHtml } from './html.js';

/** Writes report.json and report.html into the run folder and returns their paths. */
export async function writeReport(report: RunReport, runDir: string): Promise<{ json: string; html: string }> {
  await mkdir(runDir, { recursive: true });
  const json = path.join(runDir, 'report.json');
  const html = path.join(runDir, 'report.html');
  await writeFile(json, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  await writeFile(html, renderHtml(report), 'utf8');
  return { json, html };
}
