import { describe, expect, it } from 'vitest';

import { decodeLine, describeLine, encodeBrain, encodeWords, isLineFor, lineHash } from './bot-line';
import type { Seat } from './bot-spec';

const NAMED: Seat = { key: 'enemy', kind: 'text', label: 'My enemy', maxChars: 10, default: 'Pigeons.' };
const OPEN: Seat = { key: 'open.1', kind: 'text', open: true, maxChars: 10 };
const LINK: Seat = { key: 'obsession.1', kind: 'link', label: 'I can’t stop thinking about', maxChars: 50, default: 'x' };

describe('encoding and reading a line', () => {
  it('writes a named line as its words alone, so a label smuggled in is not stored', () => {
    const bytes = encodeWords(NAMED, { text: ' cats ', label: 'not mine to set' });
    expect(new TextDecoder().decode(bytes)).toBe('{"text":"cats"}');
  });

  it('writes an open line with its name, and a link with its destination', () => {
    expect(new TextDecoder().decode(encodeWords(OPEN, { text: 'cats', label: 'I believe' }))).toBe(
      '{"text":"cats","label":"I believe"}',
    );
    expect(new TextDecoder().decode(encodeWords(LINK, { text: 'frogs', href: 'https://frogs.example/' }))).toBe(
      '{"text":"frogs","href":"https://frogs.example/"}',
    );
  });

  it('reads back what it wrote, by the seat’s kind', () => {
    expect(decodeLine('text', encodeWords(OPEN, { text: 'cats', label: 'I believe' }))).toEqual({
      text: 'cats',
      label: 'I believe',
      href: null,
      brain: null,
    });
    expect(decodeLine('brain', encodeBrain({ provider: 'openrouter', model: 'tiny/model' }))?.brain).toEqual({
      provider: 'openrouter',
      model: 'tiny/model',
    });
  });

  it('keeps a destination only on a link seat', () => {
    const bytes = encodeWords(LINK, { text: 'frogs', href: 'https://frogs.example/' });
    expect(decodeLine('link', bytes)?.href).toBe('https://frogs.example/');
    expect(decodeLine('text', bytes)?.href).toBeNull();
  });

  it('reads nothing from bytes that are not a line of that kind', () => {
    const utf8 = (s: string) => new TextEncoder().encode(s);
    expect(decodeLine('text', utf8('not json'))).toBeNull();
    expect(decodeLine('text', utf8('["cats"]'))).toBeNull();
    expect(decodeLine('text', utf8('{"text":"  "}'))).toBeNull();
    expect(decodeLine('text', utf8('{"model":"a/b","provider":"openrouter"}'))).toBeNull();
    expect(decodeLine('brain', utf8('{"text":"a/b"}'))).toBeNull();
    expect(decodeLine('text', new Uint8Array([0xff, 0xfe, 0x00]))).toBeNull();
    expect(decodeLine('face', utf8('{"text":"cats"}'))).toBeNull();
  });

  it('describes any raw line for a screen that has only its hash', () => {
    expect(describeLine(encodeBrain({ provider: 'openrouter', model: 'a/b' })).text).toBe('a/b');
    expect(describeLine(encodeWords(OPEN, { text: 'cats', label: 'I believe' }))).toEqual({
      text: 'cats',
      href: null,
      label: 'I believe',
    });
    expect(describeLine(new Uint8Array([1, 2, 3])).text).toBeNull();
  });
});

describe('isLineFor', () => {
  it('accepts the bytes the chain points at and nothing else', () => {
    const bytes = encodeWords(NAMED, { text: 'cats' });
    const other = encodeWords(NAMED, { text: 'dogs' });
    expect(isLineFor(bytes, lineHash(bytes))).toBe(true);
    expect(isLineFor(bytes, lineHash(bytes).toUpperCase().replace('0X', '0x') as `0x${string}`)).toBe(true);
    expect(isLineFor(other, lineHash(bytes))).toBe(false);
    expect(isLineFor(null, lineHash(bytes))).toBe(false);
    expect(isLineFor(bytes, null)).toBe(false);
  });
});
