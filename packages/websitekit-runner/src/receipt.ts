import type { Address, Hex } from 'viem';
import type { MindLine, ModelRef, Moment } from '@websitekit/sdk/agents';

/**
 * A receipt: what the runner read and what it wrote, one per output. Its `mindHash` is checkable by
 * anyone from the chain at `block` and IPFS (`checkReceipt`); its body is the runner's word.
 *
 * **The same shape as the receipts a site serving bots publishes** (`/v1/minds/<bot>/outputs/<id>`) — `bot`,
 * `token`, `block`, `spec`, `mindHash`, `mind` — so one checker reads both. What a runner adds is
 * after: the chain, which brain the seat chose and why it was refused, why an attempt failed.
 * Names no holder: a line is owned or rented, never by whom.
 */
export interface Receipt {
  /** The site the bot's lines are. */
  bot: Address;
  token: { collection: Address; id: string };
  chain: number;
  /** The runner's own count, from 1. */
  id: string;
  kind: 'scheduled' | 'reaction' | 'failed';
  /** The post; null when the attempt failed. */
  body: string | null;
  failure: string | null;
  /** The model that answered, as its endpoint says. */
  model: string;
  brain: { asked: string; chosen: ModelRef | null; refused: string | null };
  /** The spec's IPFS address. */
  spec: string;
  block: string;
  mindHash: Hex;
  moment: Moment;
  at: string;
  /** The mind as read, most expensive first: brain and face included. */
  mind: Array<{ key: string; label: string; kind: string; words: string | null; source: 'chain' | 'default'; price: string; rented: boolean }>;
}

export function mindOf(lines: readonly MindLine[]): Receipt['mind'] {
  return lines.map((l) => ({
    key: l.key,
    label: l.label,
    kind: l.kind,
    words: l.text,
    source: l.source,
    price: l.charged.toString(),
    rented: l.rented,
  }));
}

/** The receipt's lines as the SDK's schedule reads a last run. */
export function lastRunOf(receipt: Pick<Receipt, 'mind' | 'at'> | null) {
  return receipt ? { lines: receipt.mind.map((m) => ({ key: m.key, text: m.words })), at: new Date(receipt.at) } : null;
}
