import type { CheckResult, FailureCode, RunReport, Severity } from '../results.js';
import type { IssueState } from '../state/store.js';
import type { TicketDraft } from '../trackers/types.js';
import { humanize } from './keys.js';

/** Failures that share one root-cause key. */
export interface Group {
  key: string;
  keyHash: string;
  title: string;
  severity: Severity;
  members: CheckResult[];
}

const EXPECTED: Record<FailureCode, string> = {
  health: 'the health URL answers 2xx and every role can sign in',
  'sign-in': 'the role can sign in',
  status: 'every call answers without an error',
  'no-answer': 'the API answers in time',
  'not-loaded': 'the page opens',
  'redirect-sign-in': 'the page opens for a signed-in user',
  'missing-element': 'the page shows its main content',
  'error-text': 'no error message on the page',
  'script-error': 'no script errors',
  'console-error': 'no errors in the browser console',
  'write-on-load': 'opening a page does not change any data',
  slow: 'ready within the time budget',
  'permission-leak': 'a refusal (403) for roles without access',
  'refusal-status': 'a refusal (403) for roles without access',
  'unknown-id': 'a 404 for an id that does not exist',
};

function checkLabel(m: CheckResult): string {
  if (m.suite === 'page') return `Page ${humanize(m.id.split(':')[1] ?? '')} (${m.target ?? ''}) as ${m.role}`;
  if (m.suite === 'api') return `${m.target ?? m.id}${m.id.endsWith('#unknown-id') ? ' with an unknown id' : ''} as ${m.role}`;
  if (m.suite === 'signin') return `Sign-in as ${m.role}`;
  return m.id;
}

function steps(m: CheckResult): string[] {
  if (m.suite === 'page') return [`Sign in as ${m.role}.`, `Open ${m.target}.`];
  if (m.suite === 'api') {
    const unknown = m.id.endsWith('#unknown-id') ? ' with an id that does not exist' : '';
    return [`Sign in as ${m.role}.`, `Call ${m.target}${unknown} with the same session.`];
  }
  if (m.suite === 'signin') return [`Open the sign-in page.`, `Sign in as ${m.role}.`];
  return [`Call ${m.target ?? 'the health URL'}.`];
}

/** PLAN.md section 7: what the ticket says. Facts only; there is no guessing in phase 2. */
export function renderTicket(
  group: Group,
  issue: IssueState,
  report: RunReport,
  options: { tags: string[]; relatedTo?: string },
): TicketDraft {
  const first = group.members[0] as CheckResult;
  const code = first.failure?.code;
  const lines: string[] = [];

  lines.push(`**Severity:** ${group.severity}`, '');
  if (options.relatedTo) {
    lines.push(`**Possible regression:** an earlier ticket for this root cause (${options.relatedTo}) was closed.`, '');
  }
  lines.push('## Steps to reproduce', '', ...steps(first).map((s, i) => `${i + 1}. ${s}`), '');
  lines.push(`**Expected:** ${code ? EXPECTED[code] : 'the check passes'}.`);
  lines.push(`**Actual:** ${first.failure?.message ?? first.detail}.`, '');

  lines.push(`## Affected (${group.members.length})`, '');
  for (const m of group.members.slice(0, 15)) lines.push(`- ${checkLabel(m)}: ${m.detail}`);
  if (group.members.length > 15) lines.push(`- and ${group.members.length - 15} more`);
  lines.push('');

  const observations = (first.observations ?? []).filter((o) => o.message !== first.failure?.message).slice(0, 5);
  const screenshots = group.members.filter((m) => m.screenshot).slice(0, 5);
  if (observations.length > 0 || screenshots.length > 0) {
    lines.push('## Evidence', '');
    for (const o of observations) lines.push(`- ${o.message}`);
    for (const m of screenshots) lines.push(`- Screenshot: runs/${report.runId}/${m.screenshot} (in the output folder)`);
    lines.push('');
  }

  lines.push('## History', '');
  lines.push(`- First seen: ${issue.firstSeen}`);
  lines.push(`- Seen in ${issue.occurrences} run(s), ${issue.consecutiveFailingRuns} in a row`);
  lines.push(`- Environment: target "${report.target}", run ${report.runId} at ${report.startedAt}, QA Patrol ${report.tool.version}`);
  lines.push('');
  // Machine-readable: QA Patrol finds its tickets again by this line, even without its state file.
  lines.push(`Root-cause key: ${group.keyHash} (${group.key})`);

  return {
    key: group.key,
    keyHash: group.keyHash,
    title: group.title,
    severity: group.severity,
    body: lines.join('\n'),
    tags: options.relatedTo ? [...options.tags, 'possible-regression'] : options.tags,
    ...(options.relatedTo ? { relatedTo: options.relatedTo } : {}),
  };
}
