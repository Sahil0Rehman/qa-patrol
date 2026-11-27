import { appendFile, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { TicketDraft, TicketRef, Tracker } from './types.js';

/**
 * Dry-run tracker: one Markdown file per ticket. Set `status: closed` in a file's header to
 * close it; if the failure comes back, QA Patrol files a new ticket linked to the old one.
 */
export class FileTracker implements Tracker {
  readonly name = 'file';

  constructor(
    private readonly dir: string,
    private readonly now: () => Date = () => new Date(),
  ) {}

  async list(): Promise<TicketRef[]> {
    let names: string[];
    try {
      names = (await readdir(this.dir)).filter((n) => n.endsWith('.md')).sort();
    } catch {
      return [];
    }
    const tickets: TicketRef[] = [];
    for (const name of names) {
      const header = parseHeader(await readFile(path.join(this.dir, name), 'utf8'));
      if (!header.key) continue;
      tickets.push({
        id: name.slice(0, -3),
        keyHash: header.key,
        status: header.status === 'closed' ? 'closed' : 'open',
        url: path.join(this.dir, name),
      });
    }
    return tickets;
  }

  async create(draft: TicketDraft): Promise<TicketRef> {
    await mkdir(this.dir, { recursive: true });
    const now = this.now();
    const day = now.toISOString().slice(0, 10).replace(/-/g, '');
    const existing = new Set(await readdir(this.dir));
    let id = `${day}-${draft.keyHash}`;
    for (let n = 2; existing.has(`${id}.md`); n++) id = `${day}-${draft.keyHash}-${n}`;
    const file = path.join(this.dir, `${id}.md`);
    const header = [
      '---',
      `id: ${id}`,
      'status: open',
      `severity: ${draft.severity}`,
      `key: ${draft.keyHash}`,
      `created: ${now.toISOString()}`,
      `tags: ${draft.tags.join(', ')}`,
      ...(draft.relatedTo ? [`related: ${draft.relatedTo}`] : []),
      '---',
    ].join('\n');
    const activity = `\n\n## Activity\n\n- ${now.toISOString()} Filed by QA Patrol.\n`;
    await writeFile(file, `${header}\n\n# ${draft.title}\n\n${draft.body.trim()}${activity}`, 'utf8');
    return { id, keyHash: draft.keyHash, status: 'open', url: file };
  }

  async comment(id: string, text: string): Promise<void> {
    await appendFile(path.join(this.dir, `${id}.md`), `- ${this.now().toISOString()} ${text}\n`, 'utf8');
  }
}

function parseHeader(text: string): Record<string, string> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  const fields: Record<string, string> = {};
  for (const line of match?.[1]?.split(/\r?\n/) ?? []) {
    const m = /^([\w-]+):\s*(.*)$/.exec(line);
    if (m?.[1]) fields[m[1]] = (m[2] ?? '').trim();
  }
  return fields;
}
