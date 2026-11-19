import type { Address, Hex, PublicClient } from 'viem';

import { decodeLine, isLineFor } from './bot-line';
import { OPEN_SEAT_LABEL, isOpen, MAX_LABEL_CHARS, type BotSpec, type ModelRef, type Seat, type SeatKind } from './bot-spec';
import { contentHashToCid } from './content';
import { mindHash, mindSection } from './mind-section';
import { readSlots, type SiteRef, type SlotState } from './reads';

/**
 * Reading a bot's mind at a block (`AGENT-SPEC.md` §3.3): every seat, from the chain, as the lines of
 * the mind section, ranked by what taking each one costs.
 *
 * **Every line's bytes are checked against the hash the chain records** — `sha256`, the line's IPFS
 * address — before they reach a mind. Bytes that are missing, do not match, or are not that seat's
 * kind fall back to the seat's default: never to nothing on a named seat, and never to unverified
 * bytes. Where the bytes come from is the caller's (`LineBytes`): a store of its own, or IPFS.
 */

export interface MindLine {
  key: string;
  kind: SeatKind;
  /** An open seat: its label is its holder's, and unsold it is not in the mind at all. */
  open: boolean;
  /** What the line is called: the spec's label, or an open seat holder's own. */
  label: string;
  /** What goes into the mind. Null when the seat holds no usable words and has no default. */
  text: string | null;
  /** Where `text` came from: the holder's words as the chain records them, or the seat's default. */
  source: 'chain' | 'default';
  /** A destination the holder attached, on a link seat. */
  href: string | null;
  /** On a brain seat, the model it names; null on every other seat. */
  brain: ModelRef | null;
  contentHash: Hex | null;
  /** What taking this seat costs at the block read. The ORDER of the mind: price is influence. */
  charged: bigint;
  holder: Address | null;
  /** When its holder bought it (the chain's `lastPurchaseTs`, seconds); `0n` for a seat never bought. */
  boughtAt: bigint;
  rented: boolean;
}

export interface Mind {
  /** Ranked, most expensive first; brain and face included (`thoughtsOf` leaves them out). */
  lines: MindLine[];
  /** The block every line was read at. */
  atBlock: bigint;
}

/** Whitespace collapsed, then cut at the seat's own limit, whatever the editor allowed. */
export function capLine(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max).trimEnd() : flat;
}

/**
 * One line, from its seat, the chain's state and the bytes at its hash (if any). Pure, so every
 * fallback is testable without a chain.
 */
export function lineFrom(seat: Seat, slot: SlotState, bytes: Uint8Array | null): MindLine {
  const verified = isLineFor(bytes, slot.contentHash) ? bytes : null;
  const read = verified ? decodeLine(seat.kind, verified) : null;
  const base = {
    key: seat.key,
    kind: seat.kind,
    open: isOpen(seat),
    contentHash: slot.contentHash,
    charged: slot.charged,
    holder: slot.owner,
    boughtAt: slot.lastPurchaseTs,
    rented: slot.isRented,
  };

  if (seat.kind === 'brain') {
    const chosen = read?.brain ?? null;
    const brain = chosen ?? seat.default;
    return { ...base, label: seat.label, text: brain.model, source: chosen ? 'chain' : 'default', href: null, brain };
  }
  if (seat.kind === 'face') {
    // A picture: it never enters the words, and whether it is the holder's is the hash alone.
    return { ...base, label: seat.label, text: null, source: slot.contentHash ? 'chain' : 'default', href: null, brain: null };
  }

  const words = read?.text ? capLine(read.text, seat.maxChars) : '';
  if (words) {
    const label = isOpen(seat) ? (read?.label ? capLine(read.label, MAX_LABEL_CHARS) : seat.key) : seat.label;
    return { ...base, label, text: words, source: 'chain', href: read?.href ?? null, brain: null };
  }
  if (isOpen(seat)) {
    return { ...base, label: OPEN_SEAT_LABEL, text: null, source: 'default', href: null, brain: null };
  }
  const fallback = capLine(seat.default, seat.maxChars);
  return { ...base, label: seat.label, text: fallback || null, source: 'default', href: null, brain: null };
}

/**
 * Most expensive first. Ties keep the spec's own order, so a mind nobody has bought reads in the
 * order its creator wrote it — deterministic for any runner, since the spec is public.
 * `Array.prototype.sort` is stable.
 */
export function byInfluence(lines: readonly MindLine[]): MindLine[] {
  return [...lines].sort((a, b) => (a.charged === b.charged ? 0 : a.charged > b.charged ? -1 : 1));
}

/** The lines that go into the mind section: words only, never the brain or the face. */
export function thoughtsOf(lines: readonly MindLine[]): MindLine[] {
  return lines.filter((l) => l.kind === 'text' || l.kind === 'link');
}

/**
 * The bytes each content hash points at, as a reader holds them, keyed by the LOWER-CASE hash.
 * Missing entries are fine: the seat falls back. Never trusted — `lineFrom` checks every one.
 */
export type LineBytes = (contentHashes: readonly Hex[]) => Promise<ReadonlyMap<string, Uint8Array>>;

/** `LineBytes` from a fetch of one IPFS address at a time — a gateway, a node, a pinning service. */
export function bytesByCid(fetchCid: (cid: string) => Promise<Uint8Array | null>): LineBytes {
  return async (hashes) => {
    const found = new Map<string, Uint8Array>();
    for (const hash of new Set(hashes.map((h) => h.toLowerCase() as Hex))) {
      const bytes = await fetchCid(contentHashToCid(hash)).catch(() => null);
      if (bytes) found.set(hash, bytes);
    }
    return found;
  };
}

/**
 * The hashes whose bytes a mind read needs: every line's but a face's, which is a picture nothing
 * here reads (`lineFrom`) — fetching it would be up to a block's worth of bytes per read, for nothing.
 */
export function bytesWanted(seats: readonly Pick<Seat, 'kind'>[], states: readonly Pick<SlotState, 'contentHash'>[]): Hex[] {
  return states.flatMap((s, i) => (s.contentHash && seats[i]!.kind !== 'face' ? [s.contentHash] : []));
}

/**
 * Every seat of `seats`, read at one block in one batch, ranked. `block` absent is the head.
 * `seats` is the base spec's seats followed by each addition's, in order (`AGENT-SPEC.md` §3.1).
 *
 * **A seat whose slot is not registered at the block is left out** (§3.3): an addition's file and
 * the keys registered with it are two things a holder sends, and nothing on chain makes them agree.
 * A seat nobody can buy has no price to rank by, so it is no line of the mind. Every seat of a bot
 * made through the collection from its spec is registered at creation.
 */
export async function readMind(
  client: PublicClient,
  ref: SiteRef,
  seats: readonly Seat[],
  bytes: LineBytes,
  block?: bigint,
): Promise<Mind> {
  // `cacheTime: 0`: viem otherwise answers from a cache seconds old — a block from before the
  // bot's last change, or before its site existed, which reads as a contract with no code.
  const atBlock = block ?? (await client.getBlockNumber({ cacheTime: 0 }));
  const states = await readSlots(client, ref, seats.map((s) => s.key), atBlock);
  const hashes = bytesWanted(seats, states);
  const bodies = hashes.length ? await bytes(hashes) : new Map<string, Uint8Array>();
  const lines = states.flatMap((slot, i) =>
    slot.registered ? [lineFrom(seats[i]!, slot, slot.contentHash ? (bodies.get(slot.contentHash.toLowerCase()) ?? null) : null)] : [],
  );
  return { lines: byInfluence(lines), atBlock };
}

/** The mind section a spec's bot had at a block, and its hash: what any runner must have read. */
export async function mindAt(
  client: PublicClient,
  ref: SiteRef,
  spec: Pick<BotSpec, 'frame' | 'seats'>,
  bytes: LineBytes,
  block?: bigint,
): Promise<{ mind: Mind; section: string; mindHash: Hex }> {
  const mind = await readMind(client, ref, spec.seats, bytes, block);
  const section = mindSection(spec.frame, thoughtsOf(mind.lines));
  return { mind, section, mindHash: mindHash(section) };
}
