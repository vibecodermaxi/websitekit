import { describe, expect, it } from 'vitest';

import { encodeText } from './content';
import type { SlotState } from './reads';

import { encodeBrain, encodeWords, lineHash } from './bot-line';
import { byInfluence, bytesWanted, lineFrom, thoughtsOf, type MindLine } from './mind-read';
import type { Seat } from './bot-spec';

const HOLDER = '0x1111111111111111111111111111111111111111' as const;

function slot(over: Partial<SlotState> = {}): SlotState {
  return {
    key: 'belief.1',
    keyHash: '0x00',
    owner: null,
    contentHash: null,
    floor: 5n,
    effectiveFloor: 5n,
    lastPrice: 0n,
    askFloor: 0n,
    lastPurchaseTs: 0n,
    version: 0,
    takes: 0,
    registered: true,
    isAvailable: true,
    isUnclaimed: true,
    charged: 5n,
    tenant: null,
    rentalExpiry: 0n,
    unaccruedRent: 0n,
    netCost: 5n,
    isFreeCarry: false,
    isRented: false,
    ratePerDay: 0n,
    maxDurationSecs: 0n,
    isListed: false,
    ...over,
  } as SlotState;
}

const NAMED: Seat = { key: 'belief.1', kind: 'text', label: 'I believe', maxChars: 280, default: 'the default' };
const OPEN: Seat = { key: 'open.1', kind: 'text', open: true, maxChars: 20 };
const LINK: Seat = { key: 'obsession.1', kind: 'link', label: 'I can’t stop thinking about', maxChars: 280, default: 'd' };
const BRAIN: Seat = { key: 'model', kind: 'brain', label: 'My brain', default: { provider: 'openrouter', model: 'default/model' } };

/** A line's bytes and the hash the chain would hold for them. */
function written(seat: Seat, text: string, extra: { label?: string; href?: string } = {}) {
  const bytes = encodeWords(seat, { text, ...extra });
  return { bytes, hash: lineHash(bytes) };
}

describe('lineFrom: what a seat puts into the prompt', () => {
  it("uses the holder's words when the bytes are the ones the chain points at", () => {
    const w = written(NAMED, 'cats are the government');
    const line = lineFrom(NAMED, slot({ contentHash: w.hash, owner: HOLDER }), w.bytes);
    expect(line).toMatchObject({ text: 'cats are the government', source: 'chain', holder: HOLDER, label: 'I believe' });
  });

  it('carries when its holder bought it, on every kind of seat', () => {
    const w = written(NAMED, 'cats');
    for (const seat of [NAMED, OPEN, BRAIN]) {
      expect(lineFrom(seat, slot({ contentHash: w.hash, owner: HOLDER, lastPurchaseTs: 1_700_000_123n }), w.bytes).boughtAt).toBe(1_700_000_123n);
    }
    expect(lineFrom(NAMED, slot(), null).boughtAt).toBe(0n);
  });

  it('falls back to the default when the bytes do not match the hash', () => {
    const w = written(NAMED, 'cats are the government');
    const other = written(NAMED, 'something substituted');
    const line = lineFrom(NAMED, slot({ contentHash: w.hash }), other.bytes);
    expect(line).toMatchObject({ text: 'the default', source: 'default' });
  });

  it('falls back when the bytes are missing, are the old envelope, or are not words', () => {
    const w = written(NAMED, 'cats');
    expect(lineFrom(NAMED, slot({ contentHash: w.hash }), null).source).toBe('default');
    // The first build's format: hashed as an envelope, so its hash is not its sha256.
    const envelope = encodeText('cats');
    expect(lineFrom(NAMED, slot({ contentHash: envelope.hash }), envelope.bytes).source).toBe('default');
    const brainBytes = encodeBrain({ provider: 'openrouter', model: 'a/b' });
    expect(lineFrom(NAMED, slot({ contentHash: lineHash(brainBytes) }), brainBytes).source).toBe('default');
  });

  it('cuts at the seat’s own limit whatever the editor allowed', () => {
    const short: Seat = { ...NAMED, maxChars: 10 } as Seat;
    const bytes = new TextEncoder().encode(JSON.stringify({ text: 'x'.repeat(50) }));
    expect(lineFrom(short, slot({ contentHash: lineHash(bytes) }), bytes).text).toHaveLength(10);
  });

  it('keeps an unsold open seat out of the mind, and takes a sold one’s name from its holder', () => {
    expect(lineFrom(OPEN, slot(), null)).toMatchObject({ text: null, open: true, label: 'Open line', source: 'default' });
    const w = written(OPEN, 'frogs are owed money', { label: 'I believe' });
    expect(lineFrom(OPEN, slot({ contentHash: w.hash }), w.bytes)).toMatchObject({
      text: 'frogs are owed money',
      label: 'I believe',
      source: 'chain',
    });
  });

  it('never lets a named seat’s holder rename it', () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ text: 'cats', label: 'My new boss' }));
    expect(lineFrom(NAMED, slot({ contentHash: lineHash(bytes) }), bytes).label).toBe('I believe');
  });

  it('reads a link seat as its words and keeps where it points', () => {
    const w = written(LINK, 'frogs, constantly', { href: 'https://frogs.example/' });
    expect(lineFrom(LINK, slot({ contentHash: w.hash }), w.bytes)).toMatchObject({
      text: 'frogs, constantly',
      href: 'https://frogs.example/',
      source: 'chain',
    });
  });

  it('reads the brain as a model, and its default when nobody chose one', () => {
    const bytes = encodeBrain({ provider: 'openrouter', model: 'tiny/model' });
    expect(lineFrom(BRAIN, slot({ contentHash: lineHash(bytes) }), bytes)).toMatchObject({
      kind: 'brain',
      brain: { provider: 'openrouter', model: 'tiny/model' },
      source: 'chain',
    });
    expect(lineFrom(BRAIN, slot(), null)).toMatchObject({ brain: BRAIN.default, source: 'default' });
  });
});

describe('byInfluence', () => {
  const line = (key: string, charged: bigint) => ({ key, charged }) as MindLine;

  it('puts the most expensive line first and keeps the spec’s order on a tie', () => {
    const ordered = byInfluence([line('a', 5n), line('b', 9n), line('c', 5n), line('d', 7n)]);
    expect(ordered.map((l) => l.key)).toEqual(['b', 'd', 'a', 'c']);
  });

  it('breaks a tie by the spec’s order, not the keys’ — `self.core` before `enemy` when both are unsold', () => {
    const ordered = byInfluence([line('self.core', 5n), line('enemy', 5n), line('belief.1', 5n)]);
    expect(ordered.map((l) => l.key)).toEqual(['self.core', 'enemy', 'belief.1']);
  });
});

describe('thoughtsOf', () => {
  it('keeps the brain and the face out of the thoughts, and nothing else', () => {
    const lines = [
      { key: 'model', kind: 'brain' },
      { key: 'face', kind: 'face' },
      { key: 'belief.1', kind: 'text' },
      { key: 'obsession.1', kind: 'link' },
    ] as MindLine[];
    expect(thoughtsOf(lines).map((l) => l.key)).toEqual(['belief.1', 'obsession.1']);
  });
});

describe('bytesWanted', () => {
  it('fetches every line’s bytes but a face’s, and nothing for a line with no hash', () => {
    const seats = [{ kind: 'text' }, { kind: 'face' }, { kind: 'brain' }, { kind: 'link' }] as const;
    const h = (n: string) => `0x${n.repeat(64)}` as const;
    expect(bytesWanted(seats, [{ contentHash: h('a') }, { contentHash: h('f') }, { contentHash: h('b') }, { contentHash: null }])).toEqual([h('a'), h('b')]);
  });
});
