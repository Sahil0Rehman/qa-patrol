import type { CheckResult, IssueAction, IssueSummary, RunReport } from '../results.js';
import type { IssueState, PatrolState } from '../state/store.js';
import type { TicketRef, Tracker } from '../trackers/types.js';
import { firstLine } from '../util/text.js';
import { ENVIRONMENT_KEY, hash10, issueTitle, rootCauseKey, SEVERITY_RANK, severityOf, worstSeverity } from './keys.js';
import { findSuppression, type Suppression } from './suppress.js';
import { renderTicket, type Group } from './ticket.js';

export interface TriageOptions {
  report: RunReport;
  state: PatrolState;
  tracker?: Tracker;
  /** False = kill switch or dry run: decide, but write nothing to the tracker. */
  filing: boolean;
  /** Cap on new tickets per run (PLAN.md 6.6). */
  maxNewTickets: number;
  tags: string[];
  suppressions: Suppression[];
  now?: Date;
}

export interface TriageResult {
  issues: IssueSummary[];
  /** Comments added to tickets whose failure stopped, and tracker problems. */
  notes: string[];
}

/** Non-S1 issues are filed only after failing in this many runs in a row (PLAN.md 6.1). */
const CONFIRM_RUNS = 2;
/** "Passing again" is noted on the ticket after this many passing runs in a row (PLAN.md 6.4). */
const PASSING_RUNS = 3;

/** Groups failures by root cause, updates the run history, and files, comments or waits (PLAN.md 6). */
export async function triage(options: TriageOptions): Promise<TriageResult> {
  const { report, state } = options;
  const now = options.now ?? new Date();
  const iso = now.toISOString();
  const today = iso.slice(0, 10);
  const notes: string[] = [];
  const writable = options.filing && options.tracker !== undefined;

  // Per-check history, for flaky detection: P pass, F fail, R passed on retry.
  for (const r of report.results) {
    if (r.status === 'skip') continue;
    const mark = r.flaky ? 'R' : r.status === 'pass' ? 'P' : 'F';
    state.checks[r.id] = `${state.checks[r.id] ?? ''}${mark}`.slice(-20);
  }

  const groups = groupFailures(report);

  // Reconcile with the tracker: it is the source of truth for which tickets exist and are open.
  let tickets: TicketRef[] | undefined;
  if (options.tracker) {
    try {
      tickets = await options.tracker.list();
    } catch (err) {
      notes.push(`Could not read tickets from ${options.tracker.name}: ${firstLine(err)}`);
    }
  }
  const latestByHash = new Map((tickets ?? []).map((t) => [t.keyHash, t] as const));
  if (tickets) {
    for (const issue of Object.values(state.issues)) {
      if (!issue.ticket) continue;
      const found = tickets.find((t) => t.id === issue.ticket?.id);
      issue.ticket.status = found ? found.status : 'missing';
    }
  }

  // Failing issues: count the run.
  const previousRunId = state.lastRunId;
  for (const group of groups) {
    const issue = (state.issues[group.key] ??= {
      key: group.key,
      keyHash: group.keyHash,
      title: group.title,
      severity: group.severity,
      firstSeen: iso,
      lastSeen: iso,
      occurrences: 0,
      consecutiveFailingRuns: 0,
      passingRuns: 0,
      checks: [],
    });
    issue.consecutiveFailingRuns =
      issue.lastFailedRunId !== undefined && issue.lastFailedRunId === previousRunId ? issue.consecutiveFailingRuns + 1 : 1;
    issue.occurrences += 1;
    issue.lastSeen = iso;
    issue.lastFailedRunId = report.runId;
    issue.passingRuns = 0;
    issue.passingNoted = false;
    issue.title = group.title;
    issue.severity = group.severity;
    issue.checks = group.members.map((m) => m.id);
    if (!issue.ticket || issue.ticket.status === 'missing') {
      const found = latestByHash.get(group.keyHash);
      if (found) issue.ticket = { id: found.id, ...(found.url ? { url: found.url } : {}), status: found.status };
    }
  }

  // Issues not failing now: a pass only counts if every check of the issue ran and passed.
  if (report.outcome !== 'environment-unavailable') {
    const passed = new Set(report.results.filter((r) => r.status === 'pass').map((r) => r.id));
    for (const issue of Object.values(state.issues)) {
      if (groups.some((g) => g.key === issue.key)) continue;
      if (issue.checks.length > 0 && issue.checks.every((id) => passed.has(id))) {
        issue.passingRuns += 1;
        issue.consecutiveFailingRuns = 0;
      }
    }
  }

  // Decide per issue.
  const summaries = new Map<string, IssueSummary>();
  const decide = (group: Group, issue: IssueState, action: IssueAction, note?: string): void => {
    summaries.set(group.key, {
      key: group.key,
      keyHash: group.keyHash,
      title: group.title,
      severity: group.severity,
      action,
      ...(note ? { note } : {}),
      ...(issue.ticket ? { ticket: { ...issue.ticket } } : {}),
      checks: group.members.map((m) => m.id),
      occurrences: issue.occurrences,
      consecutiveFailingRuns: issue.consecutiveFailingRuns,
      firstSeen: issue.firstSeen,
    });
  };

  const candidates: { group: Group; issue: IssueState; relatedTo?: string }[] = [];
  for (const group of groups) {
    const issue = state.issues[group.key] as IssueState;
    const suppression = findSuppression(options.suppressions, group.key, group.keyHash, today);
    if (suppression) {
      decide(group, issue, 'suppressed', `suppressed until ${suppression.until}: ${suppression.reason}`);
    } else if (needsCheckUpdate(group)) {
      decide(group, issue, 'report-only', 'the expected element is missing but nothing else went wrong: the check may need an update');
    } else if (group.members.every((m) => isFlaky(state.checks[m.id] ?? ''))) {
      decide(group, issue, 'flaky', 'these checks keep flipping between pass and fail');
    } else if (issue.ticket?.status === 'open') {
      if (writable && issue.lastCommentDay !== today) {
        try {
          await options.tracker?.comment(
            issue.ticket.id,
            `Seen again in run ${report.runId}: ${issue.occurrences} run(s) with this failure since ${issue.firstSeen}.`,
          );
          issue.lastCommentDay = today;
          decide(group, issue, 'commented');
        } catch (err) {
          decide(group, issue, 'known', `could not add a comment: ${firstLine(err)}`);
        }
      } else {
        decide(group, issue, 'known');
      }
    } else if (group.severity === 'S1' || issue.consecutiveFailingRuns >= CONFIRM_RUNS) {
      const relatedTo = issue.ticket?.status === 'closed' ? issue.ticket.id : undefined;
      candidates.push({ group, issue, ...(relatedTo ? { relatedTo } : {}) });
    } else {
      decide(group, issue, 'waiting', 'new: filed if it fails again in the next run');
    }
  }

  candidates.sort(
    (a, b) => SEVERITY_RANK[a.group.severity] - SEVERITY_RANK[b.group.severity] || a.issue.firstSeen.localeCompare(b.issue.firstSeen),
  );
  let filed = 0;
  for (const { group, issue, relatedTo } of candidates) {
    if (!writable) {
      decide(group, issue, 'not-filed', options.tracker ? 'filing is switched off' : 'no tracker that can file yet');
    } else if (filed >= options.maxNewTickets) {
      decide(group, issue, 'over-cap', `over the limit of ${options.maxNewTickets} new ticket(s) per run; filed in a later run`);
    } else {
      try {
        const draft = renderTicket(group, issue, report, { tags: options.tags, ...(relatedTo ? { relatedTo } : {}) });
        const ticket = await (options.tracker as Tracker).create(draft);
        issue.ticket = { id: ticket.id, ...(ticket.url ? { url: ticket.url } : {}), status: 'open' };
        issue.lastCommentDay = today;
        filed++;
        decide(group, issue, 'filed', relatedTo ? `possible regression of ${relatedTo}` : undefined);
      } catch (err) {
        decide(group, issue, 'not-filed', `filing failed: ${firstLine(err)}`);
      }
    }
  }

  // Tickets whose failure stopped: say so once. QA Patrol never closes tickets itself.
  for (const issue of Object.values(state.issues)) {
    if (groups.some((g) => g.key === issue.key) || issue.ticket?.status !== 'open') continue;
    if (issue.passingNoted || issue.passingRuns < PASSING_RUNS || !writable) continue;
    try {
      await options.tracker?.comment(
        issue.ticket.id,
        `Passing again: ${issue.passingRuns} runs in a row without this failure (latest: run ${report.runId}). Close the ticket once the fix is confirmed.`,
      );
      issue.passingNoted = true;
      notes.push(`${issue.ticket.id}: noted as passing again (${issue.title})`);
    } catch (err) {
      notes.push(`${issue.ticket.id}: could not add the "passing again" note: ${firstLine(err)}`);
    }
  }

  state.runs.push({ runId: report.runId, startedAt: report.startedAt, outcome: report.outcome, failed: report.summary.failed });
  state.lastRunId = report.runId;

  const issues = [...summaries.values()].sort(
    (a, b) => SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] || a.title.localeCompare(b.title),
  );
  return { issues, notes };
}

/** One group per root-cause key; an unavailable environment is always one group. */
export function groupFailures(report: RunReport): Group[] {
  const failing = report.results.filter((r) => r.status === 'fail');
  const byKey = new Map<string, CheckResult[]>();
  for (const r of failing) {
    const key = report.outcome === 'environment-unavailable' ? ENVIRONMENT_KEY : rootCauseKey(r);
    byKey.set(key, [...(byKey.get(key) ?? []), r]);
  }
  return [...byKey.entries()].map(([key, members]) => ({
    key,
    keyHash: hash10(key),
    title: issueTitle(key, members),
    severity: key === ENVIRONMENT_KEY ? 'S1' : worstSeverity(members.map(severityOf)),
    members,
  }));
}

/** PLAN.md 6.1: a missing element with no network or script trouble is probably a changed page. */
function needsCheckUpdate(group: Group): boolean {
  return group.members.every((m) => m.failure?.code === 'missing-element' && (m.observations ?? []).length === 0);
}

/** Flaky: passed on a retry recently, or flipped between pass and fail 3+ times in the last 10 runs. */
export function isFlaky(history: string): boolean {
  const recent = history.slice(-10);
  if (recent.includes('R')) return true;
  let flips = 0;
  for (let i = 1; i < recent.length; i++) if (recent[i] !== recent[i - 1]) flips++;
  return flips >= 3;
}
