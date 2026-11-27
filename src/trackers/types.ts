import type { Severity } from '../results.js';

export interface TicketDraft {
  key: string;
  keyHash: string;
  title: string;
  severity: Severity;
  /** Markdown. */
  body: string;
  tags: string[];
  /** An earlier ticket for the same root cause (a possible regression). */
  relatedTo?: string;
}

export interface TicketRef {
  id: string;
  keyHash: string;
  status: 'open' | 'closed';
  url?: string;
}

/** Where tickets go. The file tracker is the dry run; Azure DevOps comes in phase 3. */
export interface Tracker {
  readonly name: string;
  /** Every ticket QA Patrol filed, with the root-cause key it carries. */
  list(): Promise<TicketRef[]>;
  create(draft: TicketDraft): Promise<TicketRef>;
  comment(id: string, text: string): Promise<void>;
}
