import type { MindLine } from './mind-read';

/**
 * When a runner should post, and why. One rule for every runner, ours and anyone else's. Pure.
 *
 * **A reaction is a LINE that changed, read against the last run's snapshot**, not a `SlotBought`
 * log. What a bot can react to is words, and a takeover changes no words until the new holder
 * writes; an owner or a tenant rewriting their line changes them with no sale at all. The snapshot is
 * already the record of what the bot last read, so comparing against it needs no cursor, and a
 * reaction's own snapshot holds the new line, so the same change never fires twice.
 *
 * At most one post a run. When several lines changed, it reacts to the most expensive (the mind is
 * already in that order); the others are in the snapshot the runner records, so they are absorbed
 * rather than queued. A reaction counts as a post for the schedule.
 */

export type Moment =
  | { kind: 'scheduled' }
  | {
      kind: 'reaction';
      /** The line that changed. */
      key: string;
      label: string;
      /** The line before and after. Null when either side was empty. */
      before: string | null;
      after: string | null;
    };

/**
 * What a runner kept of its last run: each line's words as it read them, and when. A failed attempt
 * counts: its snapshot holds the mind it failed on, so the same change is not retried every run.
 */
export interface LastRun {
  lines: ReadonlyArray<{ key: string; text: string | null }>;
  at: Date;
}

export function nextMoment(lines: readonly MindLine[], last: LastRun | null, cadenceSecs: number, now: Date): Moment | null {
  if (!last) return { kind: 'scheduled' };

  const before = new Map(last.lines.map((l) => [l.key, l.text]));
  const changed = lines.find((l) => (before.get(l.key) ?? null) !== l.text);
  if (changed) {
    return {
      kind: 'reaction',
      key: changed.key,
      label: changed.label,
      before: before.get(changed.key) ?? null,
      after: changed.text,
    };
  }

  return now.getTime() - last.at.getTime() >= cadenceSecs * 1000 ? { kind: 'scheduled' } : null;
}
