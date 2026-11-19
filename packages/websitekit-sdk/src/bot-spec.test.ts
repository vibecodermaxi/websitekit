import { describe, expect, it } from 'vitest';

import {
  DEFAULT_SEAT_CHARS,
  MAX_SEAT_CHARS,
  brainSeatOf,
  canonicalAddition,
  canonicalSpec,
  parseAddition,
  parseSpec,
  seatOf,
  type BotSpec,
} from './bot-spec';

const SPEC = {
  spec: 1,
  name: 'Gerald',
  frame: 'You are Gerald.',
  seats: [
    { key: 'self.core', kind: 'text', label: 'Who I am', maxChars: 280, default: 'A mind at auction.' },
    { key: 'model', kind: 'brain', label: 'My brain', default: { provider: 'openrouter', model: 'some/model' } },
    { key: 'open.1', kind: 'text', open: true, maxChars: 140 },
  ],
};

function problems(over: Record<string, unknown>): string[] {
  const parsed = parseSpec({ ...SPEC, ...over });
  return parsed.ok ? [] : parsed.problems;
}

function seatProblems(seat: Record<string, unknown>): string[] {
  return problems({ seats: [SPEC.seats[0], seat] });
}

describe('parseSpec', () => {
  it('reads a spec with a named seat, a brain and an open seat', () => {
    const parsed = parseSpec(SPEC);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(brainSeatOf(parsed.spec)?.key).toBe('model');
    expect(seatOf(parsed.spec, 'open.1')).toEqual({ key: 'open.1', kind: 'text', open: true, maxChars: 140 });
  });

  it('gives a seat with no limit the default limit, and writes it out', () => {
    const parsed = parseSpec({ ...SPEC, seats: [{ key: 'a', kind: 'text', label: 'A', default: 'x' }] });
    expect(parsed.ok && parsed.spec.seats[0]).toMatchObject({ maxChars: DEFAULT_SEAT_CHARS });
  });

  it('refuses a field it does not know, at the top and on a seat', () => {
    expect(problems({ price: 5 })).toEqual(['the spec has an unknown field "price"']);
    expect(seatProblems({ key: 'b', kind: 'text', label: 'B', default: 'x', floor: '5.00' })).toEqual([
      '"b" has an unknown field "floor"',
    ]);
  });

  it('refuses "open" written as anything but true, rather than reading it as open', () => {
    expect(seatProblems({ key: 'b', kind: 'text', open: false, maxChars: 10 })).toEqual(['"b": "open" can only be true']);
  });

  it('refuses an open seat carrying a label or default words', () => {
    expect(seatProblems({ key: 'b', kind: 'text', open: true, maxChars: 10, label: 'B' })).toEqual([
      '"b" is open, so it has no "label"',
    ]);
  });

  it('refuses a default longer than its own seat holds, and not one at it', () => {
    expect(seatProblems({ key: 'b', kind: 'text', label: 'B', maxChars: 5, default: 'xxxxx' })).toEqual([]);
    expect(seatProblems({ key: 'b', kind: 'text', label: 'B', maxChars: 5, default: 'xxxxxx' })).toHaveLength(1);
  });

  it('refuses a seat limit outside 1 to the maximum, and accepts both ends', () => {
    for (const ok of [1, MAX_SEAT_CHARS]) expect(seatProblems({ key: 'b', kind: 'text', open: true, maxChars: ok })).toEqual([]);
    for (const bad of [0, MAX_SEAT_CHARS + 1, 2.5]) {
      expect(seatProblems({ key: 'b', kind: 'text', open: true, maxChars: bad })).toHaveLength(1);
    }
  });

  it('refuses a key twice, two brains, two faces, and a mind with no words', () => {
    expect(seatProblems({ ...SPEC.seats[0] })).toContain('"self.core" is used twice');
    expect(problems({ seats: [...SPEC.seats, { ...SPEC.seats[1], key: 'model.2' }] })).toEqual(['a bot has one brain at most']);
    const face = (key: string) => ({ key, kind: 'face', label: 'Face', default: null });
    expect(problems({ seats: [SPEC.seats[0], face('f1'), face('f2')] })).toEqual(['a bot has one face at most']);
    expect(problems({ seats: [SPEC.seats[1]] })).toEqual(['a bot needs at least one line of words']);
  });

  it('refuses a key the chain would refuse', () => {
    expect(seatProblems({ key: 'Not A Key', kind: 'text', open: true, maxChars: 5 })[0]).toMatch(/not a valid key/);
  });

  it('refuses a brain default that is not a provider and a model', () => {
    const brain = (d: unknown) => ({ key: 'm', kind: 'brain', label: 'Brain', default: d });
    expect(seatProblems(brain({ provider: 'openrouter', model: 'x/y' }))).toEqual([]);
    expect(seatProblems(brain('x/y'))).toHaveLength(1);
    expect(seatProblems(brain({ provider: 'Open Router', model: 'x/y' }))).toHaveLength(1);
    expect(seatProblems(brain({ provider: 'openrouter', model: ' ' }))).toHaveLength(1);
    expect(seatProblems(brain({ provider: 'openrouter', model: 'x/y', key: 'sk' }))).toHaveLength(1);
  });

  it('refuses a face default that is not an IPFS address', () => {
    const face = (d: unknown) => ({ key: 'f', kind: 'face', label: 'Face', default: d });
    expect(seatProblems(face(null))).toEqual([]);
    expect(seatProblems(face('bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy'))).toEqual([]);
    expect(seatProblems(face('https://example.com/me.png'))).toHaveLength(1);
  });

  it('refuses another version, a blank name and a blank frame', () => {
    expect(problems({ spec: 2 })).toHaveLength(1);
    expect(problems({ name: ' ' })).toEqual(['the bot has no name']);
    expect(problems({ frame: '' })).toEqual(['the bot has no frame']);
  });
});

describe('canonicalSpec', () => {
  it('writes the same bytes for the same spec, whatever order its fields came in', () => {
    const a = parseSpec(SPEC);
    const shuffled = {
      seats: SPEC.seats.map((s) => Object.fromEntries(Object.entries(s).reverse())),
      frame: SPEC.frame,
      name: SPEC.name,
      spec: 1,
    };
    const b = parseSpec(shuffled);
    expect(a.ok && b.ok).toBe(true);
    expect(canonicalSpec((a as { spec: BotSpec }).spec)).toBe(canonicalSpec((b as { spec: BotSpec }).spec));
  });

  it('parses back to the spec it came from', () => {
    const parsed = parseSpec(SPEC);
    if (!parsed.ok) throw new Error('fixture');
    const again = parseSpec(JSON.parse(canonicalSpec(parsed.spec)));
    expect(again).toEqual(parsed);
  });
});

describe('parseAddition', () => {
  const parsed = parseSpec(SPEC);
  if (!parsed.ok) throw new Error('fixture');
  const before = parsed.spec.seats;
  const open2 = { key: 'open.2', kind: 'text', open: true, maxChars: 140 };
  const additionProblems = (raw: unknown) => {
    const read = parseAddition(raw, before);
    return read.ok ? [] : read.problems;
  };

  it('reads seats in the spec’s own seat format, with no seat of words needed', () => {
    const face = { key: 'face', kind: 'face', label: 'My face', default: null };
    expect(parseAddition({ spec: 1, seats: [open2, face] }, before)).toEqual({ ok: true, addition: { spec: 1, seats: [open2, face] } });
  });

  it('refuses a key the bot already has, or one twice in the addition', () => {
    expect(additionProblems({ spec: 1, seats: [{ ...open2, key: 'open.1' }] })).toEqual(['"open.1" is already a seat']);
    expect(additionProblems({ spec: 1, seats: [open2, open2] })).toEqual(['"open.2" is used twice']);
  });

  it('counts the seats before it: a second brain or a second face is refused', () => {
    expect(additionProblems({ spec: 1, seats: [{ ...SPEC.seats[1], key: 'model.2' }] })).toEqual(['a bot has one brain at most']);
    const face = (key: string) => ({ key, kind: 'face', label: 'Face', default: null });
    expect(parseAddition({ spec: 1, seats: [face('f2')] }, [...before, face('f1') as never]).ok).toBe(false);
  });

  it('refuses anything but a version and seats, and an addition of nothing', () => {
    expect(additionProblems({ spec: 1, seats: [open2], name: 'x' })).toEqual(['the addition has an unknown field "name"']);
    expect(additionProblems({ spec: 2, seats: [open2] })).toEqual(['this reads version 1 additions only']);
    expect(additionProblems({ spec: 1, seats: [] })).toEqual(['the addition has no seats']);
    expect(additionProblems([open2])).toEqual(['an addition is an object']);
  });

  it('writes the same bytes for the same seats, which parse back to them', () => {
    const read = parseAddition({ seats: [Object.fromEntries(Object.entries(open2).reverse())], spec: 1 }, before);
    if (!read.ok) throw new Error('fixture');
    expect(canonicalAddition(read.addition)).toBe(JSON.stringify({ spec: 1, seats: [open2] }));
    expect(parseAddition(JSON.parse(canonicalAddition(read.addition)), before)).toEqual(read);
  });
});
