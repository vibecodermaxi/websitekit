import { assertValidSlotKey } from './keys';

/**
 * A bot's spec: the shape of its mind and its creator's words, fixed for good at creation and pinned
 * on IPFS by its hash (`AGENT-SPEC.md` §3.1). The protocol half of a bot: anyone can read a spec
 * and, with the chain, rebuild exactly what the bot's mind says (§3.4).
 *
 * **A leaf.** No server imports, so the creation screen can validate as a person types, with the
 * same function the creation action calls.
 *
 * **Parsed strictly.** A spec can never be changed once pinned, so a field this version does not
 * know is refused rather than ignored: a reader that ignored it and one that did not would read two
 * minds from one file. Prices are not here at all — floors live on chain and nowhere else.
 */

export const SPEC_VERSION = 1;

/** One line's kind. Brain and face never enter the prompt's words (§3.1). */
export type SeatKind = 'text' | 'link' | 'brain' | 'face';

/** A model, by its provider's own id. The provider list is open; a runner says what it can run. */
export interface ModelRef {
  provider: string;
  model: string;
}

/** A line the creator named, with the words it holds until someone buys it. */
export interface NamedWordsSeat {
  key: string;
  kind: 'text' | 'link';
  label: string;
  maxChars: number;
  default: string;
}

/** A line with no label and no words until its buyer writes both. Not in the mind until sold. */
export interface OpenSeat {
  key: string;
  kind: 'text' | 'link';
  open: true;
  maxChars: number;
}

export interface BrainSeat {
  key: string;
  kind: 'brain';
  label: string;
  default: ModelRef;
}

export interface FaceSeat {
  key: string;
  kind: 'face';
  label: string;
  /** The default picture's IPFS address, or null for none. */
  default: string | null;
}

export type Seat = NamedWordsSeat | OpenSeat | BrainSeat | FaceSeat;

export interface BotSpec {
  spec: typeof SPEC_VERSION;
  name: string;
  frame: string;
  seats: Seat[];
}

/** The same 1–100 the image boards' name takes on chain, counted here in characters. */
export const MAX_NAME_CHARS = 100;
export const MAX_FRAME_CHARS = 6_000;
/** A line, not an essay. Each seat sets its own limit up to this. */
export const MAX_SEAT_CHARS = 1_000;
/** What a seat holds when its spec does not say. The first build's cap. */
export const DEFAULT_SEAT_CHARS = 280;
export const MAX_LABEL_CHARS = 40;
/** What screens call an open seat before anybody has named it. */
export const OPEN_SEAT_LABEL = 'Open line';

const PROVIDER = /^[a-z0-9][a-z0-9-]{0,31}$/;
const CID = /^b[a-z2-7]{20,}$/;

export function isOpen(seat: Seat): seat is OpenSeat {
  return 'open' in seat && seat.open === true;
}

export function brainSeatOf(spec: Pick<BotSpec, 'seats'>): BrainSeat | null {
  return (spec.seats.find((s) => s.kind === 'brain') as BrainSeat | undefined) ?? null;
}

export function seatOf(spec: Pick<BotSpec, 'seats'>, key: string): Seat | null {
  return spec.seats.find((s) => s.key === key) ?? null;
}

/** How many characters of words a seat holds; zero for a brain or a face. */
export function seatChars(seat: Seat): number {
  return seat.kind === 'text' || seat.kind === 'link' ? seat.maxChars : 0;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function unknownFields(row: Record<string, unknown>, allowed: readonly string[]): string[] {
  return Object.keys(row).filter((k) => !allowed.includes(k));
}

function nonBlank(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function seatProblems(raw: unknown, index: number): { problems: string[]; seat: Seat | null } {
  const where = `seat ${index + 1}`;
  if (!isRecord(raw)) return { problems: [`${where} is not an object`], seat: null };
  const problems: string[] = [];
  const key = raw.key;
  if (typeof key !== 'string') return { problems: [`${where} has no key`], seat: null };
  try {
    assertValidSlotKey(key);
  } catch (error) {
    problems.push(`"${key}" is not a valid key: ${(error as Error).message.split(' — ').pop()}`);
  }
  const name = `"${key}"`;
  const kind = raw.kind;

  if (kind === 'text' || kind === 'link') {
    const maxChars = raw.maxChars ?? DEFAULT_SEAT_CHARS;
    if (typeof maxChars !== 'number' || !Number.isInteger(maxChars) || maxChars < 1 || maxChars > MAX_SEAT_CHARS) {
      problems.push(`${name} must hold a whole number of characters from 1 to ${MAX_SEAT_CHARS}`);
    }
    const max = typeof maxChars === 'number' ? maxChars : DEFAULT_SEAT_CHARS;
    if (raw.open !== undefined) {
      if (raw.open !== true) problems.push(`${name}: "open" can only be true`);
      problems.push(...unknownFields(raw, ['key', 'kind', 'open', 'maxChars']).map((f) => `${name} is open, so it has no "${f}"`));
      return { problems, seat: problems.length ? null : { key, kind, open: true, maxChars: max } };
    }
    problems.push(...unknownFields(raw, ['key', 'kind', 'label', 'maxChars', 'default']).map((f) => `${name} has an unknown field "${f}"`));
    if (!nonBlank(raw.label)) problems.push(`${name} has no label`);
    else if (raw.label.length > MAX_LABEL_CHARS) problems.push(`${name}'s label is over ${MAX_LABEL_CHARS} characters`);
    if (!nonBlank(raw.default)) problems.push(`${name} has no default words`);
    else if (raw.default.length > max) problems.push(`${name}'s default is ${raw.default.length} characters, over its ${max}`);
    return {
      problems,
      seat: problems.length ? null : { key, kind, label: raw.label as string, maxChars: max, default: raw.default as string },
    };
  }

  if (kind === 'brain') {
    problems.push(...unknownFields(raw, ['key', 'kind', 'label', 'default']).map((f) => `${name} has an unknown field "${f}"`));
    if (!nonBlank(raw.label)) problems.push(`${name} has no label`);
    else if (raw.label.length > MAX_LABEL_CHARS) problems.push(`${name}'s label is over ${MAX_LABEL_CHARS} characters`);
    const ref = raw.default;
    const refOk =
      isRecord(ref) &&
      unknownFields(ref, ['provider', 'model']).length === 0 &&
      typeof ref.provider === 'string' &&
      PROVIDER.test(ref.provider) &&
      nonBlank(ref.model);
    if (!refOk) problems.push(`${name}'s default must be { "provider", "model" }`);
    return {
      problems,
      seat: problems.length
        ? null
        : { key, kind, label: raw.label as string, default: { provider: (ref as ModelRef).provider, model: (ref as ModelRef).model } },
    };
  }

  if (kind === 'face') {
    problems.push(...unknownFields(raw, ['key', 'kind', 'label', 'default']).map((f) => `${name} has an unknown field "${f}"`));
    if (!nonBlank(raw.label)) problems.push(`${name} has no label`);
    else if (raw.label.length > MAX_LABEL_CHARS) problems.push(`${name}'s label is over ${MAX_LABEL_CHARS} characters`);
    const face = raw.default ?? null;
    if (face !== null && !(typeof face === 'string' && CID.test(face))) problems.push(`${name}'s default must be an IPFS address or null`);
    return {
      problems,
      seat: problems.length ? null : { key, kind, label: raw.label as string, default: face as string | null },
    };
  }

  return { problems: [`${name} has no kind this version knows (text, link, brain or face)`], seat: null };
}

export type ParsedSpec = { ok: true; spec: BotSpec } | { ok: false; problems: string[] };

/** A spec out of anything — a parsed file, a form — with every problem at once, or the spec. */
export function parseSpec(raw: unknown): ParsedSpec {
  if (!isRecord(raw)) return { ok: false, problems: ['a spec is an object'] };
  const problems: string[] = [];
  problems.push(...unknownFields(raw, ['spec', 'name', 'frame', 'seats']).map((f) => `the spec has an unknown field "${f}"`));
  if (raw.spec !== SPEC_VERSION) problems.push(`this reads version ${SPEC_VERSION} specs only`);
  if (!nonBlank(raw.name)) problems.push('the bot has no name');
  else if (raw.name.length > MAX_NAME_CHARS) problems.push(`the name is over ${MAX_NAME_CHARS} characters`);
  if (!nonBlank(raw.frame)) problems.push('the bot has no frame');
  else if (raw.frame.length > MAX_FRAME_CHARS) problems.push(`the frame is over ${MAX_FRAME_CHARS} characters`);

  let seats: Seat[] = [];
  if (!Array.isArray(raw.seats) || raw.seats.length === 0) {
    problems.push('the bot has no seats');
  } else {
    const read = seatList(raw.seats, []);
    problems.push(...read.problems);
    seats = read.seats;
    if (!seats.some((s) => s.kind === 'text' || s.kind === 'link')) problems.push('a bot needs at least one line of words');
  }

  if (problems.length) return { ok: false, problems };
  return { ok: true, spec: { spec: SPEC_VERSION, name: raw.name as string, frame: raw.frame as string, seats } };
}

/**
 * A list of seats, each read as a spec's seat, and checked against `before` — the seats a bot
 * already has — as well as against each other: one implementation for a spec and an addition, so
 * the two can never disagree on what a seat is.
 */
function seatList(rows: readonly unknown[], before: readonly Seat[]): { problems: string[]; seats: Seat[] } {
  const problems: string[] = [];
  const seats: Seat[] = [];
  rows.forEach((row, i) => {
    const read = seatProblems(row, i);
    problems.push(...read.problems);
    if (read.seat) seats.push(read.seat);
  });
  const keys = rows.map((s) => (isRecord(s) ? s.key : undefined));
  const repeated = [...new Set(keys.filter((k, i) => typeof k === 'string' && keys.indexOf(k) !== i))];
  for (const key of repeated) problems.push(`"${key}" is used twice`);
  const had = new Set(before.map((s) => s.key));
  for (const key of new Set(keys)) if (typeof key === 'string' && had.has(key)) problems.push(`"${key}" is already a seat`);
  const all = [...before, ...seats];
  if (all.filter((s) => s.kind === 'brain').length > 1) problems.push('a bot has one brain at most');
  if (all.filter((s) => s.kind === 'face').length > 1) problems.push('a bot has one face at most');
  return { problems, seats };
}

/**
 * Seats added after creation (`AGENT-SPEC.md` §3.1 *Additions*): a file of the base spec's own seat
 * format and nothing else, `{"spec":1,"seats":[…]}`, pinned the same way, its digest recorded by
 * the collection. Its seats come after every seat before them.
 */
export interface SpecAddition {
  spec: typeof SPEC_VERSION;
  seats: Seat[];
}

export type ParsedAddition = { ok: true; addition: SpecAddition } | { ok: false; problems: string[] };

/**
 * An addition, read against the seats the bot has before it — the base spec's and every earlier
 * addition's. Parsed as strictly as a spec: an unknown field, a key used before, a second brain or a
 * second face is refused. Unlike a spec it needs no seat of words: the bot has those already.
 */
export function parseAddition(raw: unknown, before: readonly Seat[]): ParsedAddition {
  if (!isRecord(raw)) return { ok: false, problems: ['an addition is an object'] };
  const problems = unknownFields(raw, ['spec', 'seats']).map((f) => `the addition has an unknown field "${f}"`);
  if (raw.spec !== SPEC_VERSION) problems.push(`this reads version ${SPEC_VERSION} additions only`);
  let seats: Seat[] = [];
  if (!Array.isArray(raw.seats) || raw.seats.length === 0) {
    problems.push('the addition has no seats');
  } else {
    const read = seatList(raw.seats, before);
    problems.push(...read.problems);
    seats = read.seats;
  }
  if (problems.length) return { ok: false, problems };
  return { ok: true, addition: { spec: SPEC_VERSION, seats } };
}

/** One seat's canonical fields, in their one order: shared by a spec and an addition. */
function canonicalSeat(seat: Seat): Record<string, unknown> {
  if (isOpen(seat)) return { key: seat.key, kind: seat.kind, open: true, maxChars: seat.maxChars };
  if (seat.kind === 'brain') {
    return { key: seat.key, kind: seat.kind, label: seat.label, default: { provider: seat.default.provider, model: seat.default.model } };
  }
  if (seat.kind === 'face') return { key: seat.key, kind: seat.kind, label: seat.label, default: seat.default };
  return { key: seat.key, kind: seat.kind, label: seat.label, maxChars: seat.maxChars, default: seat.default };
}

/**
 * The bytes that are pinned, always the same for the same spec: fields in one order, no spacing,
 * defaults written out. Two specs that mean the same thing pin to the same address.
 */
export function canonicalSpec(spec: BotSpec): string {
  return JSON.stringify({ spec: spec.spec, name: spec.name, frame: spec.frame, seats: spec.seats.map(canonicalSeat) });
}

/** An addition's pinned bytes, written as `canonicalSpec` writes a spec's. */
export function canonicalAddition(addition: SpecAddition): string {
  return JSON.stringify({ spec: addition.spec, seats: addition.seats.map(canonicalSeat) });
}
