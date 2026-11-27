import { createHash } from 'node:crypto';
import type { CheckResult, Severity } from '../results.js';

/** The first 10 hex characters of a SHA-256: short, stable ids for keys and fingerprints. */
export function hash10(text: string): string {
  return createHash('sha256').update(text).digest('hex').slice(0, 10);
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** "/api/orders/0190f5a2-...-abc" -> "/api/orders/:id". Ids are UUIDs, numbers, long hex or prefix-number like "ord-1001". */
export function routeTemplate(path: string): string {
  return path
    .split('/')
    .map((segment) => {
      if (!segment || segment.startsWith(':')) return segment;
      const isId =
        UUID.test(segment) || /^\d+$/.test(segment) || /^[0-9a-f]{12,}$/i.test(segment) || /^[a-z]+[-_]\d+$/i.test(segment);
      return isId ? ':id' : segment;
    })
    .join('/');
}

/** One line, with ids, emails, dates and numbers replaced, so the same failure always reads the same. */
export function normalizeText(text: string): string {
  return (text.split('\n')[0] ?? '')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '<uuid>')
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, '<email>')
    .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z?/g, '<date>')
    .replace(/\d+(\.\d+)?/g, '<n>')
    .trim()
    .slice(0, 200);
}

/** The thing that was checked, without the role: "page:orders", "api:GET /api/orders", "health". */
export function checkSubject(result: CheckResult): string {
  if (result.suite === 'page') return `page:${result.id.split(':')[1] ?? result.id}`;
  if (result.suite === 'api') return `api:${result.target ?? result.id}`;
  return result.suite === 'signin' ? 'signin' : result.id;
}

/** PLAN.md 6.2: identifies one failing check. */
export function checkFingerprint(result: CheckResult): string {
  const f = result.failure;
  return hash10(`${result.id}|${f?.kind ?? ''}|${normalizeText(f?.message ?? '')}`);
}

export const ENVIRONMENT_KEY = 'environment-unavailable';

/**
 * PLAN.md 6.2: identifies the underlying problem; tickets are keyed by it. A failing call is keyed
 * by method, route template and status, so every page and role that hit it shares one key.
 */
export function rootCauseKey(result: CheckResult): string {
  const f = result.failure;
  if (!f) return `ok ${result.id}`;
  const req = f.request;
  const route = req ? `${req.method} ${routeTemplate(req.path)}` : '';
  switch (f.code) {
    case 'health':
      return ENVIRONMENT_KEY;
    case 'sign-in':
      return `sign-in ${result.role ?? ''}`.trim();
    case 'permission-leak':
      return `permission-leak ${route}`;
    case 'unknown-id':
      return `unknown-id ${route} ${req?.status ?? ''}`.trim();
    case 'write-on-load':
      return `write-on-load ${route}`;
    case 'refusal-status':
      return `refusal ${route} ${req?.status ?? ''}`.trim();
    case 'status':
      if (req) return `${route} ${req.status ?? ''}`.trim();
      break;
    default:
      break;
  }
  return `${f.code ?? f.kind} ${checkSubject(result)} ${normalizeText(f.message)}`.trim();
}

/** PLAN.md 6.5, rule-based. */
export function severityOf(result: CheckResult): Severity {
  switch (result.failure?.code) {
    case 'health':
    case 'sign-in':
    case 'permission-leak':
      return 'S1';
    case 'status':
    case 'no-answer':
    case 'not-loaded':
    case 'redirect-sign-in':
    case 'missing-element':
    case 'error-text':
    case 'refusal-status':
      return 'S2';
    default:
      return 'S3';
  }
}

export const SEVERITY_RANK: Record<Severity, number> = { S1: 1, S2: 2, S3: 3, S4: 4 };

export function worstSeverity(severities: Severity[]): Severity {
  return severities.reduce<Severity>((worst, s) => (SEVERITY_RANK[s] < SEVERITY_RANK[worst] ? s : worst), 'S4');
}

/** "security-dashboard" -> "Security dashboard" */
export function humanize(id: string): string {
  const words = id.replace(/[-_]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** A ticket title for a group of failures that share one root cause. */
export function issueTitle(key: string, members: CheckResult[]): string {
  const first = members[0];
  const f = first?.failure;
  const req = f?.request;
  const route = req ? `${req.method} ${routeTemplate(req.path)}` : '';
  const pageIds = [...new Set(members.filter((m) => m.suite === 'page').map((m) => m.id.split(':')[1] ?? ''))];
  const pages =
    pageIds.length === 0
      ? ''
      : pageIds.slice(0, 3).map(humanize).join(', ') + (pageIds.length > 3 ? ` and ${pageIds.length - 3} more` : '');
  const roles = [...new Set(members.map((m) => m.role).filter(Boolean))].join(', ');

  let title: string;
  if (key === ENVIRONMENT_KEY) title = `Environment unavailable: ${f?.message ?? 'health check failed'}`;
  else if (f?.code === 'sign-in') title = `Sign-in fails for role ${first?.role ?? '?'}`;
  else if (f?.code === 'permission-leak') title = `Permission leak: ${roles || 'a non-admin role'} can call ${route}`;
  else if (f?.code === 'unknown-id') title = `${route} returns ${req?.status ?? '?'} for an unknown id (expected 404)`;
  else if (f?.code === 'write-on-load') title = `${pages || 'A page'} sends ${route} while loading`;
  else if (f?.code === 'status' && req) title = `${pages ? `${pages}: ` : ''}${route} returns ${req.status ?? '?'}`;
  else title = `${pages || (first ? checkSubject(first) : '')}: ${f?.message ?? ''}`;
  return `[QA Patrol] ${title}`.slice(0, 200);
}
