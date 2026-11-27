import { describe, expect, it } from 'vitest';
import type { CheckResult, Outcome, RunReport } from '../src/results.js';
import { emptyState, type PatrolState } from '../src/state/store.js';
import type { TicketDraft, TicketRef, Tracker } from '../src/trackers/types.js';
import { hash10, issueTitle, normalizeText, rootCauseKey, routeTemplate, severityOf } from '../src/triage/keys.js';
import type { Suppression } from '../src/triage/suppress.js';
import { isFlaky, triage } from '../src/triage/triage.js';

class MemoryTracker implements Tracker {
  readonly name = 'memory';
  tickets: (TicketRef & { draft: TicketDraft; comments: string[] })[] = [];
  async list(): Promise<TicketRef[]> {
    return this.tickets.map(({ id, keyHash, status }) => ({ id, keyHash, status }));
  }
  async create(draft: TicketDraft): Promise<TicketRef> {
    const ticket = { id: `T${this.tickets.length + 1}`, keyHash: draft.keyHash, status: 'open' as const, draft, comments: [] };
    this.tickets.push(ticket);
    return { id: ticket.id, keyHash: ticket.keyHash, status: ticket.status };
  }
  async comment(id: string, text: string): Promise<void> {
    this.tickets.find((t) => t.id === id)?.comments.push(text);
  }
}

const ordersDown = (page: string, role: string): CheckResult => ({
  id: `page:${page}:${role}`,
  suite: 'page',
  role,
  target: `/${page}`,
  status: 'fail',
  durationMs: 1,
  attempts: 2,
  detail: 'GET /api/orders returned 500',
  failure: { kind: 'http_5xx', code: 'status', message: 'GET /api/orders returned 500', request: { method: 'GET', path: '/api/orders', status: 500 } },
});

const pass = (id: string, suite: CheckResult['suite'] = 'page'): CheckResult => ({ id, suite, status: 'pass', durationMs: 1, attempts: 1, detail: 'ok' });

const leak: CheckResult = {
  id: 'api:viewer:GET /api/settings',
  suite: 'api',
  role: 'viewer',
  target: 'GET /api/settings',
  status: 'fail',
  durationMs: 1,
  attempts: 2,
  detail: 'permission leak',
  failure: { kind: 'contract', code: 'permission-leak', message: 'permission leak: role "viewer" got 200', request: { method: 'GET', path: '/api/settings', status: 200 } },
};

const leak2: CheckResult = { ...leak, id: 'api:viewer:GET /api/users', target: 'GET /api/users', failure: { ...leak.failure!, request: { method: 'GET', path: '/api/users', status: 200 } } };

let runCounter = 0;
function report(results: CheckResult[], outcome?: Outcome): RunReport {
  runCounter++;
  const failed = results.filter((r) => r.status === 'fail').length;
  return {
    tool: { name: 'qa-patrol', version: 'test' },
    runId: `run-${runCounter}`,
    target: 'demo',
    mode: 'read-only',
    startedAt: '2026-11-27T08:00:00.000Z',
    finishedAt: '2026-11-27T08:01:00.000Z',
    durationMs: 60_000,
    outcome: outcome ?? (failed > 0 ? 'failures' : 'pass'),
    summary: { passed: results.length - failed, failed, skipped: 0 },
    results,
  };
}

function setup() {
  const state: PatrolState = emptyState('demo');
  const tracker = new MemoryTracker();
  const day1 = new Date('2026-11-27T08:00:00Z');
  const step = (results: CheckResult[], opts: { now?: Date; outcome?: Outcome; filing?: boolean; cap?: number; suppressions?: Suppression[] } = {}) =>
    triage({
      report: report(results, opts.outcome),
      state,
      tracker,
      filing: opts.filing ?? true,
      maxNewTickets: opts.cap ?? 5,
      tags: ['qa-patrol'],
      suppressions: opts.suppressions ?? [],
      now: opts.now ?? day1,
    });
  return { state, tracker, step, day1 };
}

describe('keys', () => {
  it('turns ids in URLs into :id', () => {
    expect(routeTemplate('/api/findings/0190f5a2-1b2c-7d3e-8f40-123456789abc')).toBe('/api/findings/:id');
    expect(routeTemplate('/api/orders/ord-1001/items/42')).toBe('/api/orders/:id/items/:id');
    expect(routeTemplate('/api/v1/orders')).toBe('/api/v1/orders');
  });

  it('normalizes messages so the same failure reads the same', () => {
    expect(normalizeText('took 3.4 s (budget 1.0 s) for a@b.com\nstack')).toBe('took <n> s (budget <n> s) for <email>');
  });

  it('gives every page and role behind one failing call the same root-cause key', () => {
    const a = rootCauseKey(ordersDown('dashboard', 'admin'));
    const b = rootCauseKey(ordersDown('orders', 'viewer'));
    expect(a).toBe('GET /api/orders 500');
    expect(b).toBe(a);
    expect(rootCauseKey(leak)).toBe('permission-leak GET /api/settings');
  });

  it('ranks severity by rule', () => {
    expect(severityOf(leak)).toBe('S1');
    expect(severityOf(ordersDown('orders', 'admin'))).toBe('S2');
    expect(severityOf({ ...leak, failure: { kind: 'script_error', code: 'script-error', message: 'x' } })).toBe('S3');
  });

  it('writes titles people can read', () => {
    expect(issueTitle('GET /api/orders 500', [ordersDown('security-dashboard', 'admin'), ordersDown('orders', 'admin')])).toBe(
      '[QA Patrol] Security dashboard, Orders: GET /api/orders returns 500',
    );
    expect(issueTitle('permission-leak GET /api/settings', [leak])).toBe('[QA Patrol] Permission leak: viewer can call GET /api/settings');
  });

  it('spots flaky histories', () => {
    expect(isFlaky('PPPPF')).toBe(false);
    expect(isFlaky('PFPF')).toBe(true);
    expect(isFlaky('PPR')).toBe(true);
  });
});

describe('triage lifecycle', () => {
  it('files an S2 only after a second failing run, then comments at most once a day', async () => {
    const { step, tracker, day1 } = setup();
    const failing = [ordersDown('dashboard', 'admin'), ordersDown('orders', 'viewer')];

    const r1 = await step(failing);
    expect(r1.issues).toHaveLength(1);
    expect(r1.issues[0]).toMatchObject({ action: 'waiting', severity: 'S2', key: 'GET /api/orders 500' });
    expect(tracker.tickets).toHaveLength(0);

    const r2 = await step(failing);
    expect(r2.issues[0]?.action).toBe('filed');
    expect(tracker.tickets).toHaveLength(1);
    expect(tracker.tickets[0]?.draft.body).toContain(`Root-cause key: ${hash10('GET /api/orders 500')} (GET /api/orders 500)`);
    expect(tracker.tickets[0]?.draft.body).toContain('## Affected (2)');

    expect((await step(failing)).issues[0]?.action).toBe('known');
    const nextDay = new Date(day1.getTime() + 24 * 3600 * 1000);
    expect((await step(failing, { now: nextDay })).issues[0]?.action).toBe('commented');
    expect(tracker.tickets).toHaveLength(1);
    expect(tracker.tickets[0]?.comments[0]).toContain('Seen again');
  });

  it('files S1 issues at once', async () => {
    const { step, tracker } = setup();
    const r = await step([leak]);
    expect(r.issues[0]).toMatchObject({ action: 'filed', severity: 'S1' });
    expect(tracker.tickets[0]?.draft.title).toBe('[QA Patrol] Permission leak: viewer can call GET /api/settings');
  });

  it('notes "passing again" once after three passing runs, and never closes the ticket', async () => {
    const { step, tracker } = setup();
    await step([leak]);
    const passing = [pass(leak.id, 'api')];
    await step(passing);
    await step(passing);
    const third = await step(passing);
    expect(third.notes.join()).toContain('passing again');
    await step(passing);
    expect(tracker.tickets[0]?.comments.filter((c) => c.startsWith('Passing again'))).toHaveLength(1);
    expect(tracker.tickets[0]?.status).toBe('open');
  });

  it('files a linked ticket when a closed issue comes back', async () => {
    const { step, tracker } = setup();
    await step([leak]);
    const first = tracker.tickets[0];
    if (first) first.status = 'closed';
    await step([pass(leak.id, 'api')]);
    const r = await step([leak]);
    expect(r.issues[0]).toMatchObject({ action: 'filed', note: 'possible regression of T1' });
    expect(tracker.tickets[1]?.draft).toMatchObject({ relatedTo: 'T1', tags: ['qa-patrol', 'possible-regression'] });
  });

  it('respects the cap on new tickets per run, most severe first', async () => {
    const { step, tracker } = setup();
    const r1 = await step([leak, leak2], { cap: 1 });
    expect(r1.issues.map((i) => i.action).sort()).toEqual(['filed', 'over-cap']);
    expect(tracker.tickets).toHaveLength(1);
    await step([leak, leak2], { cap: 1 });
    expect(tracker.tickets).toHaveLength(2);
  });

  it('honours suppressions until their date', async () => {
    const { step, tracker } = setup();
    const key = 'permission-leak GET /api/settings';
    const r = await step([leak], { suppressions: [{ key: hash10(key), until: '2026-12-31', reason: 'fix in progress' }] });
    expect(r.issues[0]).toMatchObject({ action: 'suppressed', note: 'suppressed until 2026-12-31: fix in progress' });
    const expired = await step([leak], { suppressions: [{ key, until: '2026-11-01', reason: 'old' }] });
    expect(expired.issues[0]?.action).toBe('filed');
    expect(tracker.tickets).toHaveLength(1);
  });

  it('does not file a missing element with no other trouble: the check may need an update', async () => {
    const { step, tracker } = setup();
    const missing: CheckResult = {
      ...pass('page:orders:admin'),
      status: 'fail',
      failure: { kind: 'assertion', code: 'missing-element', message: 'expected element h1 did not appear' },
    };
    await step([missing]);
    const r = await step([missing]);
    expect(r.issues[0]?.action).toBe('report-only');
    expect(tracker.tickets).toHaveLength(0);
  });

  it('does not file checks that keep flipping', async () => {
    const { step, tracker } = setup();
    const failing = [ordersDown('orders', 'admin')];
    const passing = [pass('page:orders:admin')];
    await step(failing);
    await step(passing);
    await step(failing);
    await step(passing);
    const r = await step(failing);
    expect(r.issues[0]?.action).toBe('flaky');
    expect(tracker.tickets).toHaveLength(0);
  });

  it('turns an unavailable environment into one S1 ticket', async () => {
    const { step, tracker } = setup();
    const health: CheckResult = {
      id: 'health',
      suite: 'health',
      target: '/api/health',
      status: 'fail',
      durationMs: 1,
      attempts: 3,
      detail: 'down',
      failure: { kind: 'http_5xx', code: 'health', message: 'GET /api/health returned 503' },
    };
    const r = await step([health], { outcome: 'environment-unavailable' });
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ key: 'environment-unavailable', severity: 'S1', action: 'filed' });
    expect(tracker.tickets[0]?.draft.title).toBe('[QA Patrol] Environment unavailable: GET /api/health returned 503');
  });

  it('writes nothing when filing is switched off', async () => {
    const { step, tracker } = setup();
    const r = await step([leak], { filing: false });
    expect(r.issues[0]).toMatchObject({ action: 'not-filed', note: 'filing is switched off' });
    expect(tracker.tickets).toHaveLength(0);
  });

  it('finds its open ticket again after the state file is lost, instead of filing a duplicate', async () => {
    const first = setup();
    await first.step([leak]);
    const second = setup();
    second.tracker.tickets = first.tracker.tickets;
    const r = await second.step([leak]);
    // It cannot know whether it already commented today, so it adds one "seen again" comment.
    expect(r.issues[0]).toMatchObject({ action: 'commented', ticket: { id: 'T1', status: 'open' } });
    expect(second.tracker.tickets).toHaveLength(1);
  });

  it('does not count a run as passing when the checks did not run (for example with --only)', async () => {
    const { step, state } = setup();
    await step([ordersDown('orders', 'admin')]);
    await step([pass('page:dashboard:admin')]);
    expect(state.issues['GET /api/orders 500']?.passingRuns).toBe(0);
    await step([pass('page:orders:admin')]);
    expect(state.issues['GET /api/orders 500']?.passingRuns).toBe(1);
  });
});
