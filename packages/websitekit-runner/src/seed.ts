import type { Address, Hex } from 'viem';

import type { Receipt } from './receipt';
import type { BotSource } from './source';

/**
 * A runner's starting memory, read once from receipts another runner published: a bot moved from
 * one runner to another carries on rather than starting over. Without it the new runner knows no
 * earlier post, so it posts at once and may say again what was just said; with it, it knows the
 * last posts (they go back into the prompt) and reacts only to a line that changes after them.
 *
 * Read only while the state holds no receipt (`runPass`), so a seed never rewrites a runner's own
 * memory. **Refused whole** when any receipt is not this bot's or is not a receipt: a pass fails
 * rather than starting from nothing, which is what the seed was asked for to avoid.
 *
 * A seed is the other runner's word for what the bot said. Its minds can be checked against the
 * chain like any receipt's (`websitekit-run check`).
 */

export type SeedRead = { ok: true; receipts: Receipt[] } | { ok: false; problem: string };

type Bot = Pick<BotSource, 'chain' | 'collection' | 'token' | 'site'>;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const isText = (v: unknown): v is string => typeof v === 'string';
const isTextOrNull = (v: unknown): v is string | null => v === null || typeof v === 'string';

/** One receipt as this runner keeps it, or why it is not one of this bot's. */
function receiptOf(raw: unknown, bot: Bot): Receipt | string {
  if (!isObject(raw)) return 'it is not an object';
  const token = raw.token;
  if (!(isText(raw.bot) && ADDRESS.test(raw.bot)) || !isObject(token) || !(isText(token.collection) && ADDRESS.test(token.collection)) || !isText(token.id)) {
    return 'it names no bot';
  }
  if (
    raw.bot.toLowerCase() !== bot.site.toLowerCase() ||
    token.collection.toLowerCase() !== bot.collection.toLowerCase() ||
    !/^\d{1,78}$/.test(token.id) ||
    BigInt(token.id) !== bot.token
  ) {
    return 'it is another bot’s';
  }
  if (raw.chain !== bot.chain) return `it is on chain ${String(raw.chain)}, and this bot is on ${bot.chain}`;
  if (!(isText(raw.id) && /^\d{1,18}$/.test(raw.id))) return 'its id is not a number';
  const kind = raw.kind;
  if (kind !== 'scheduled' && kind !== 'reaction' && kind !== 'failed') return 'its kind is not scheduled, reaction or failed';
  if (kind === 'failed' ? raw.body !== null : !(isText(raw.body) && raw.body.trim())) return kind === 'failed' ? 'a failed attempt has a body' : 'a post has no body';
  const failure = raw.failure ?? null;
  if (!isTextOrNull(failure)) return 'its failure is not words';
  if (!isText(raw.model)) return 'it names no model';
  if (!isText(raw.spec) || !raw.spec) return 'it names no spec';
  if (!(isText(raw.block) && /^\d{1,20}$/.test(raw.block))) return 'its block is not a number';
  if (!(isText(raw.mindHash) && /^0x[0-9a-fA-F]{64}$/.test(raw.mindHash))) return 'its mind hash is not a hash';
  if (!isText(raw.at) || Number.isNaN(Date.parse(raw.at))) return 'its time is not a time';

  const brain = raw.brain ?? null;
  if (brain !== null && !(isObject(brain) && isText(brain.asked) && isTextOrNull(brain.refused ?? null))) return 'its brain is not one';
  const moment = raw.moment ?? null;
  if (
    moment !== null &&
    !(isObject(moment) && (moment.kind === 'scheduled' || (moment.kind === 'reaction' && isText(moment.key) && isText(moment.label) && isTextOrNull(moment.before) && isTextOrNull(moment.after))))
  ) {
    return 'its moment is not one';
  }

  if (!Array.isArray(raw.mind)) return 'it has no mind';
  const mind: Receipt['mind'] = [];
  for (const m of raw.mind) {
    if (
      !isObject(m) ||
      !isText(m.key) ||
      !isText(m.label) ||
      !isText(m.kind) ||
      !isTextOrNull(m.words) ||
      (m.source !== 'chain' && m.source !== 'default') ||
      !(isText(m.price) && /^\d{1,78}$/.test(m.price)) ||
      typeof m.rented !== 'boolean'
    ) {
      return 'a line of its mind is not one';
    }
    mind.push({ key: m.key, label: m.label, kind: m.kind, words: m.words, source: m.source, price: m.price, rented: m.rented });
  }

  return {
    bot: raw.bot as Address,
    token: { collection: token.collection as Address, id: token.id },
    chain: bot.chain,
    id: raw.id,
    kind,
    body: raw.body as string | null,
    failure,
    model: raw.model,
    brain: brain as Receipt['brain'],
    spec: raw.spec,
    block: raw.block,
    mindHash: raw.mindHash as Hex,
    moment: moment as Receipt['moment'],
    at: new Date(raw.at).toISOString(),
    mind,
  };
}

/** A seed's answer as this bot's receipts, oldest first; refused whole at the first that is not. */
export function seedReceipts(raw: unknown, bot: Bot): SeedRead {
  if (!Array.isArray(raw)) return { ok: false, problem: 'it is not a list of receipts' };
  const receipts: Receipt[] = [];
  const ids = new Set<string>();
  for (const [i, item] of raw.entries()) {
    const receipt = receiptOf(item, bot);
    if (typeof receipt === 'string') return { ok: false, problem: `receipt ${i + 1}: ${receipt}` };
    if (ids.has(receipt.id)) return { ok: false, problem: `receipt ${i + 1}: its id ${receipt.id} is there twice` };
    ids.add(receipt.id);
    receipts.push(receipt);
  }
  // Oldest first, as a runner's own memory is: the newest is what the next pass compares against.
  return { ok: true, receipts: receipts.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)) };
}

/** The seed at `url` for this bot, or an error saying why not; the pass that asked fails with it. */
export async function readSeed(url: string, bot: Bot, fetchImpl: typeof fetch = fetch): Promise<Receipt[]> {
  const response = await fetchImpl(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  if (!response.ok) throw new Error(`the seed answered ${response.status}`);
  const read = seedReceipts(await response.json().catch(() => null), bot);
  if (!read.ok) throw new Error(`the seed is not this bot’s receipts: ${read.problem}`);
  return read.receipts;
}
