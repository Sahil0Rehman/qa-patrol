import type { CheckResult, IssueAction, RunReport, Suite } from '../results.js';
import { seconds } from '../util/text.js';

const SUITES: { suite: Suite; title: string }[] = [
  { suite: 'health', title: 'Health' },
  { suite: 'signin', title: 'Sign-in' },
  { suite: 'page', title: 'Pages' },
  { suite: 'api', title: 'API' },
  { suite: 'flow', title: 'Flows' },
  { suite: 'signal', title: 'Signals' },
];

const OUTCOME: Record<RunReport['outcome'], { label: string; tone: string }> = {
  pass: { label: 'Pass', tone: 'pass' },
  failures: { label: 'Failures found', tone: 'fail' },
  'environment-unavailable': { label: 'Environment unavailable', tone: 'warn' },
};

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (text: string): string => text.replace(/[&<>"']/g, (c) => ENTITIES[c] ?? c);
const rank = (r: CheckResult): number => (r.status === 'fail' ? 0 : r.status === 'skip' ? 2 : 1);

/** A self-contained HTML page for one run: failures first, with screenshots next to them. */
export function renderHtml(report: RunReport): string {
  const outcome = OUTCOME[report.outcome];
  const sections = SUITES.map(({ suite, title }) => {
    const rows = report.results.filter((r) => r.suite === suite).sort((a, b) => rank(a) - rank(b));
    if (rows.length === 0) return '';
    const failed = rows.filter((r) => r.status === 'fail').length;
    return `<section><h2>${title} <span class="muted">${rows.length} checks · ${failed} failed</span></h2>
<table><thead><tr><th>Status</th><th>Check</th><th>Role</th><th>Detail</th><th>Time</th></tr></thead><tbody>
${rows.map(row).join('\n')}
</tbody></table></section>`;
  }).join('\n');

  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>QA Patrol · ${esc(report.target)} · ${esc(report.runId)}</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--fg:#1d2433;--muted:#5b6475;--line:#dde1e8;--pass:#1a7f4b;--fail:#c4321b;--warn:#a86400;--skip:#6b7280}
@media (prefers-color-scheme:dark){:root{--bg:#14171c;--fg:#e6e8ec;--muted:#9aa3b2;--line:#2b313b;--pass:#4cc38a;--fail:#ff7a63;--warn:#f2b44c;--skip:#9aa3b2}}
body{font-family:system-ui,sans-serif;margin:0;padding:24px;background:var(--bg);color:var(--fg);line-height:1.45}
h1{margin:0 0 4px;font-size:22px}h2{font-size:17px;margin:28px 0 8px}.muted{color:var(--muted);font-weight:400;font-size:14px}
.badge{display:inline-block;padding:4px 10px;border-radius:999px;font-weight:600;color:#fff}
.badge.pass{background:var(--pass)}.badge.fail{background:var(--fail)}.badge.warn{background:var(--warn)}
.stats{display:flex;gap:24px;margin:14px 0 0}.stats b{font-size:20px;display:block}
table{border-collapse:collapse;width:100%;font-size:14px}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600}code{font-size:13px;word-break:break-all}
.pill{font-size:12px;font-weight:700}.pill.pass{color:var(--pass)}.pill.fail{color:var(--fail)}.pill.skip{color:var(--skip)}
.sev-S1{color:var(--fail)}.sev-S2{color:var(--warn)}.sev-S3,.sev-S4{color:var(--muted)}
ul{margin:6px 0 0;padding-left:18px;color:var(--muted)}img{display:block;margin-top:6px;border:1px solid var(--line);max-width:320px}
</style></head><body>
<h1>QA Patrol · ${esc(report.target)}</h1>
<div class="muted">Run ${esc(report.runId)} · ${esc(report.startedAt)} · ${seconds(report.durationMs)} · mode ${esc(report.mode)} · version ${esc(report.tool.version)}</div>
<div class="stats"><div><span class="badge ${outcome.tone}">${outcome.label}</span></div>
<div><b>${report.summary.passed}</b>passed</div><div><b>${report.summary.failed}</b>failed</div><div><b>${report.summary.skipped}</b>skipped</div></div>
${issuesSection(report)}
${sections}
</body></html>
`;
}

const ACTION_TEXT: Record<IssueAction, string> = {
  filed: 'Ticket filed',
  commented: 'Seen again (comment added)',
  known: 'Known, ticket open',
  waiting: 'New: filed if it fails again',
  'over-cap': 'Over the ticket cap for this run',
  suppressed: 'Suppressed',
  'report-only': 'Check may need an update',
  flaky: 'Flaky, not filed',
  'not-filed': 'Not filed',
};

function issuesSection(report: RunReport): string {
  const issues = report.issues ?? [];
  const notes = report.notes ?? [];
  if (issues.length === 0 && notes.length === 0) return '';
  const rows = issues
    .map(
      (i) =>
        `<tr><td><span class="pill sev-${i.severity}">${i.severity}</span></td><td>${esc(i.title.replace(/^\[QA Patrol\] /, ''))}` +
        `<div class="muted"><code>${esc(i.keyHash)}</code> ${esc(i.key)}</div></td>` +
        `<td>${ACTION_TEXT[i.action]}${i.ticket ? `<div class="muted">${esc(i.ticket.id)}</div>` : ''}${i.note ? `<div class="muted">${esc(i.note)}</div>` : ''}</td>` +
        `<td>${i.checks.length}</td><td>${i.consecutiveFailingRuns} in a row · ${i.occurrences} total</td></tr>`,
    )
    .join('\n');
  const noteList = notes.length ? `<ul>${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : '';
  return `<section><h2>Issues <span class="muted">${issues.length} root cause(s)</span></h2>
${issues.length ? `<table><thead><tr><th>Severity</th><th>Issue</th><th>Status</th><th>Checks</th><th>Runs</th></tr></thead><tbody>
${rows}
</tbody></table>` : ''}${noteList}</section>`;
}

function row(r: CheckResult): string {
  const observations = (r.observations ?? []).filter((o) => o.message !== r.failure?.message);
  const extra = observations.length
    ? `<ul>${observations.slice(0, 10).map((o) => `<li>${esc(o.message)}</li>`).join('')}${observations.length > 10 ? `<li>and ${observations.length - 10} more</li>` : ''}</ul>`
    : '';
  const shot = r.screenshot
    ? `<a href="${esc(r.screenshot)}"><img src="${esc(r.screenshot)}" alt="Screenshot of ${esc(r.id)}" loading="lazy"></a>`
    : '';
  return `<tr><td><span class="pill ${r.status}">${r.status.toUpperCase()}</span></td><td><code>${esc(r.id)}</code></td>` +
    `<td>${esc(r.role ?? '')}</td><td>${esc(r.detail)}${extra}${shot}</td><td>${r.durationMs ? seconds(r.durationMs) : ''}</td></tr>`;
}
