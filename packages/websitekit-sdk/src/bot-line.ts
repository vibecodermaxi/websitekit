import { sha256, type Hex } from 'viem';

import { isOpen, type ModelRef, type Seat, type SeatKind } from './bot-spec';

/**
 * What one line of a bot's mind holds, as bytes (`AGENT-SPEC.md` §3.2).
 *
 * **Hashed raw**, as image-board pictures are: `contentHash = sha256(bytes)`, so the hash the chain
 * holds IS the line's IPFS address, and anyone can fetch it and check it. Words are a small UTF-8
 * JSON object, written in one field order so the same line always hashes the same:
 *
 *     text   {"text": "…"}                  plus "label" on an open seat
 *     link   {"text": "…", "href": "…"}     plus "label" on an open seat
 *     brain  {"provider": "…", "model": "…"}
 *
 * A face is the picture's own bytes and is not read here.
 *
 * Reading is lenient where writing is strict, because a direct `edit` can point a seat at any
 * bytes at all: anything this cannot read is `null`, and the mind falls back to the default.
 * Whether words fit a seat before they are written is the writer's to say; this only encodes them.
 */

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder('utf-8', { fatal: true });

export function lineHash(bytes: Uint8Array): Hex {
  return sha256(bytes);
}

/** Whether these are the bytes the chain points at. The one check every reader of a line makes. */
export function isLineFor(bytes: Uint8Array | null, contentHash: Hex | null): boolean {
  return Boolean(bytes && contentHash && lineHash(bytes).toLowerCase() === contentHash.toLowerCase());
}

/** What someone is writing into a line of words. */
export interface WordsInput {
  text: string;
  /** Only an open seat takes one. */
  label?: string;
  /** Only a link seat takes one; already cleaned by the caller. */
  href?: string | null;
}

/** The bytes for a line of words, trimmed. It writes what it is given: check the words first. */
export function encodeWords(seat: Seat, input: WordsInput): Uint8Array {
  const body: Record<string, string> = { text: input.text.trim() };
  if (seat.kind === 'link' && input.href) body.href = input.href;
  if (isOpen(seat)) body.label = (input.label ?? '').trim();
  return utf8.encode(JSON.stringify(body));
}

export function encodeBrain(ref: ModelRef): Uint8Array {
  return utf8.encode(JSON.stringify({ provider: ref.provider, model: ref.model }));
}

export interface ReadLine {
  text: string | null;
  label: string | null;
  href: string | null;
  brain: ModelRef | null;
}

function parse(bytes: Uint8Array): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(fromUtf8.decode(bytes));
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

/**
 * A line's bytes, read as the seat's kind says, or null when they are not that. Never checks the
 * hash — `isLineFor` does, and every caller asks it first.
 */
export function decodeLine(kind: SeatKind, bytes: Uint8Array): ReadLine | null {
  if (kind === 'face') return null;
  const row = parse(bytes);
  if (!row) return null;
  if (kind === 'brain') {
    const provider = str(row.provider);
    const model = str(row.model);
    return provider && model ? { text: null, label: null, href: null, brain: { provider, model: model.trim() } } : null;
  }
  const text = str(row.text);
  if (!text) return null;
  return { text, label: str(row.label), href: kind === 'link' ? str(row.href) : null, brain: null };
}

/**
 * Any raw object of words, read without knowing its seat — for screens that have only a hash.
 * Words if it holds words, the model if it names one.
 */
export function describeLine(bytes: Uint8Array): { text: string | null; href: string | null; label: string | null } {
  const row = parse(bytes);
  if (!row) return { text: null, href: null, label: null };
  const text = str(row.text) ?? str(row.model);
  return { text, href: str(row.href), label: str(row.label) };
}
