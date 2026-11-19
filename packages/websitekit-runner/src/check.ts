import type { Address, Hex } from 'viem';

import type { BotSource } from './source';

/**
 * A receipt checked against the chain: its mind rebuilt at its block from the chain and IPFS, and
 * the hash compared with the one it records. Equal means the output was written from exactly the
 * mind it says. It says nothing about the output itself, which is the runner's word.
 *
 * Works on this runner's receipts and on the ones a site serving bots may publish
 * (`/v1/minds/<bot>/outputs/<id>`):
 * both carry `bot`, `token`, `block`, `spec` and `mindHash`.
 */

export interface Checkable {
  id?: string;
  bot: Address;
  token: { collection: Address; id: string };
  block: string;
  spec: string;
  mindHash: Hex;
}

export interface CheckOutcome {
  id: string | null;
  block: string;
  ok: boolean;
  /** Why it does not match; null when it does. */
  problem: string | null;
}

export async function checkReceipt(receipt: Checkable, source: BotSource): Promise<CheckOutcome> {
  const outcome = (problem: string | null): CheckOutcome => ({ id: receipt.id ?? null, block: receipt.block, ok: problem === null, problem });
  if (receipt.bot.toLowerCase() !== source.site.toLowerCase() || BigInt(receipt.token.id) !== source.token) {
    return outcome('it is a receipt of another bot');
  }
  if (receipt.spec !== source.specCid) return outcome(`it names the spec ${receipt.spec}, and the bot’s is ${source.specCid}`);
  const rebuilt = await source.read(BigInt(receipt.block));
  return rebuilt.mindHash.toLowerCase() === receipt.mindHash.toLowerCase()
    ? outcome(null)
    : outcome(`the mind at block ${receipt.block} hashes to ${rebuilt.mindHash}, and the receipt says ${receipt.mindHash}`);
}
