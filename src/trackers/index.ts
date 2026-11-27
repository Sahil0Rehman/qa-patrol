import path from 'node:path';
import type { Profile } from '../config/schema.js';
import { FileTracker } from './file.js';
import type { Tracker } from './types.js';

export interface TrackerChoice {
  tracker?: Tracker;
  tags: string[];
  note?: string;
}

/** The tracker a profile asks for. File tickets live in <out>/<dir>/<target>/. */
export function createTracker(profile: Profile, outDir: string): TrackerChoice {
  if (profile.tracker.type === 'file') {
    return { tracker: new FileTracker(path.resolve(outDir, profile.tracker.dir, profile.name)), tags: ['qa-patrol', 'ai-triage'] };
  }
  return { tags: profile.tracker.tags, note: 'Azure DevOps filing comes in phase 3, so no tickets were filed.' };
}
