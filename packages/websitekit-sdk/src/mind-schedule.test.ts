import { describe, expect, it } from 'vitest';

import type { MindLine } from './mind-read';
import { nextMoment, type LastRun } from './mind-schedule';

// The first runner's own cases, moved here with the rule (2026-11-19).

const HOUR = 3600;
const T0 = new Date('2026-10-13T12:00:00Z');
const at = (secs: number) => new Date(T0.getTime() + secs * 1000);

function line(key: string, text: string | null, charged = 5n): MindLine {
  return {
    key,
    kind: 'text',
    open: false,
    label: key,
    text,
    source: 'chain',
    href: null,
    brain: null,
    contentHash: null,
    charged,
    holder: null,
    boughtAt: 0n,
    rented: false,
  };
}
function last(lines: Array<[string, string | null]>): LastRun {
  return { at: T0, lines: lines.map(([key, text]) => ({ key, text })) };
}

describe('nextMoment', () => {
  it('posts at once when the bot has never posted', () => {
    expect(nextMoment([line('a', 'x')], null, 6 * HOUR, T0)).toEqual({ kind: 'scheduled' });
  });

  it('waits for the cadence, and posts at the second it is reached', () => {
    const lines = [line('a', 'x')];
    expect(nextMoment(lines, last([['a', 'x']]), 6 * HOUR, at(6 * HOUR - 1))).toBeNull();
    expect(nextMoment(lines, last([['a', 'x']]), 6 * HOUR, at(6 * HOUR))).toEqual({ kind: 'scheduled' });
  });

  it('reacts to a changed line at once, with its before and after', () => {
    const m = nextMoment([line('a', 'cats rule')], last([['a', 'cats nap']]), 6 * HOUR, at(60));
    expect(m).toEqual({ kind: 'reaction', key: 'a', label: 'a', before: 'cats nap', after: 'cats rule' });
  });

  it('reacts to the most expensive change when several lines changed', () => {
    // The mind arrives most expensive first; the first change in it is the one reacted to.
    const lines = [line('rich', 'new', 9n), line('poor', 'new', 1n)];
    const m = nextMoment(lines, last([['poor', 'old'], ['rich', 'old']]), 6 * HOUR, at(60));
    expect(m).toMatchObject({ kind: 'reaction', key: 'rich' });
  });

  it('treats a slot the last post never saw as changed from nothing, and a vanished line as a change', () => {
    expect(nextMoment([line('a', 'x'), line('b', 'new')], last([['a', 'x']]), 6 * HOUR, at(60))).toMatchObject({
      kind: 'reaction',
      key: 'b',
      before: null,
    });
    expect(nextMoment([line('a', null)], last([['a', 'x']]), 6 * HOUR, at(60))).toMatchObject({
      kind: 'reaction',
      after: null,
    });
  });

  it('does not react to a slot that is empty on both sides', () => {
    expect(nextMoment([line('b', null)], last([['a', 'x']]), 6 * HOUR, at(60))).toBeNull();
  });

  it('reacts to a change even before the cadence is due, and only to the words', () => {
    // Same words at a new price is no change: price orders the mind, it is not something said.
    expect(nextMoment([line('a', 'x', 99n)], last([['a', 'x']]), 6 * HOUR, at(1))).toBeNull();
  });
});
