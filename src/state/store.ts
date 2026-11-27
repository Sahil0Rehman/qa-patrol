import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Severity } from '../results.js';

/** What QA Patrol remembers about one root cause across runs. */
export interface IssueState {
  key: string;
  keyHash: string;
  title: string;
  severity: Severity;
  firstSeen: string;
  lastSeen: string;
  occurrences: number;
  consecutiveFailingRuns: number;
  /** Runs in a row in which every check of this issue ran and passed. */
  passingRuns: number;
  lastFailedRunId?: string;
  /** Check ids that failed the last time this issue was seen. */
  checks: string[];
  ticket?: { id: string; url?: string; status: 'open' | 'closed' | 'missing' };
  /** YYYY-MM-DD of the last "seen again" comment (or of filing), so there is at most one a day. */
  lastCommentDay?: string;
  passingNoted?: boolean;
}

export interface PatrolState {
  version: 1;
  target: string;
  lastRunId?: string;
  runs: { runId: string; startedAt: string; outcome: string; failed: number }[];
  issues: Record<string, IssueState>;
  /** Per check id, the last 20 outcomes: P pass, F fail, R passed on retry. */
  checks: Record<string, string>;
}

export function emptyState(target: string): PatrolState {
  return { version: 1, target, runs: [], issues: {}, checks: {} };
}

/**
 * The state is a small JSON file per target. Losing it is safe: open tickets carry their
 * root-cause key, and each run reconciles with the tracker.
 */
export async function loadState(file: string, target: string): Promise<PatrolState> {
  try {
    const state = JSON.parse(await readFile(file, 'utf8')) as PatrolState;
    if (state.version !== 1 || state.target !== target) return emptyState(target);
    return state;
  } catch {
    return emptyState(target);
  }
}

/** Written to a temporary file first, so a crash never leaves half a state file behind. */
export async function saveState(file: string, state: PatrolState): Promise<void> {
  state.runs = state.runs.slice(-50);
  await mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.tmp`;
  await writeFile(temp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
  await rename(temp, file);
}
