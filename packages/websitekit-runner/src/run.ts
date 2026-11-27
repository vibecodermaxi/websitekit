import { nextMoment, promptTokensOf, type ModelPrices, type Moment } from '@websitekit/sdk/agents';

import { chooseBrain, type BrainChoice } from './brain';
import type { Channel } from './channels';
import { postsToX, type RunnerConfig } from './config';
import { KeyRefused, type ChatAnswer } from './model';
import { buildPrompt, postFrom, RECENT_POSTS } from './prompt';
import { lastRunOf, mindOf, type Receipt } from './receipt';
import type { BotSource } from './source';
import { recentPosts, type Store } from './store';
import { xTextProblem } from './x';

/**
 * One pass of the runner: read the mind at the head, decide whether a post is due (the SDK's
 * `nextMoment`, the rule every runner shares), choose the brain under the ceiling, write,
 * keep the receipt, then send it to every channel.
 *
 * A runner with an X channel writes every post to X's rules (`xTextProblem`): the model is told them,
 * and a post that breaks them is refused and asked for again, as one over the length is.
 *
 * A model that cannot write a post twice is recorded as a `failed` receipt, which moves the schedule
 * as a post does, so the same change is not retried every pass. A refused KEY records nothing and
 * stops the pass: no prompt fixes it, and a failed receipt would swallow the change it was for.
 *
 * A runner with no receipt yet and a `seed` starts from the seed's receipts (`readSeed`), kept as its
 * own before the pass goes on, so a bot moved here carries on from where it was run before.
 */

export interface PassDeps {
  source: BotSource;
  store: Store;
  channels: Channel[];
  /** The runner's model call, with its key already in hand. */
  chat: (call: { model: string; system: string; user: string; maxTokens: number }) => Promise<ChatAnswer>;
  /** The provider's price list, or null when it cannot be read. Asked only when a ceiling prices. */
  prices: () => Promise<ModelPrices | null>;
  now: () => Date;
  /**
   * The runner's own check on what was written, after the length: a reason to refuse it, or null.
   * Optional. Code, a list of words, a classifier: the runner's rules, never the protocol's.
   */
  check?: (post: string) => string | null | Promise<string | null>;
  /** Receipts to start from while the store holds none: another runner's, for this bot. Optional. */
  seed?: () => Promise<Receipt[]>;
}

export type PassResult =
  | { kind: 'not-due' }
  | { kind: 'written'; receipt: Receipt; deliveries: Array<{ channel: string; ok: boolean; error: string | null }> };

/** Room for the retry's sentence, so the brain priced is never under what is sent. */
const RETRY_CHARS = 200;

export async function runPass(config: RunnerConfig, deps: PassDeps): Promise<PassResult> {
  const read = await deps.source.read();
  let receipts = await deps.store.receipts();
  if (!receipts.length && deps.seed) {
    receipts = await deps.seed();
    for (const seeded of receipts) await deps.store.append(seeded);
  }
  const last = receipts[receipts.length - 1] ?? null;
  const now = deps.now();
  const moment = nextMoment(read.mind.lines, lastRunOf(last), config.posts.everyHours * 3600, now);
  if (!moment) return { kind: 'not-due' };

  const recent = recentPosts(receipts, RECENT_POSTS);
  const promptOf = (refused?: string) =>
    buildPrompt({ section: read.section, recent, moment, now, maxChars: config.posts.maxChars, x: postsToX(config), rules: config.posts.rules, refused });
  const first = promptOf();
  const brain = chooseBrain(read.mind.lines, {
    provider: config.model.provider,
    fallback: config.model.default,
    ceiling: config.ceiling,
    prices: 'prices' in config.ceiling ? await deps.prices() : null,
    promptTokens: promptTokensOf(first.system.length + first.user.length + RETRY_CHARS),
    maxTokens: config.model.maxTokens,
  });

  const written = await write(config, deps, brain, first, promptOf);
  const receipt: Receipt = {
    bot: deps.source.site,
    token: { collection: deps.source.collection, id: deps.source.token.toString() },
    chain: deps.source.chain,
    id: nextId(receipts),
    kind: written.ok ? moment.kind : 'failed',
    body: written.ok ? written.post : null,
    failure: written.ok ? null : written.failure,
    model: written.model,
    brain: { asked: brain.model, chosen: brain.chosen, refused: brain.refused },
    spec: deps.source.specCid,
    block: read.mind.atBlock.toString(),
    mindHash: read.mindHash,
    moment,
    at: now.toISOString(),
    mind: mindOf(read.mind.lines),
  };
  // Kept before it is sent: a channel that fails must not make the next pass write it again.
  await deps.store.append(receipt);

  const deliveries: Array<{ channel: string; ok: boolean; error: string | null }> = [];
  for (const channel of deps.channels) {
    const outcome = await channel.send(receipt).then(
      () => ({ ok: true, error: null }),
      (error: unknown) => ({ ok: false, error: error instanceof Error ? error.message : String(error) }),
    );
    deliveries.push({ channel: channel.name, ...outcome });
    await deps.store.delivered({ id: receipt.id, channel: channel.name, ...outcome, at: new Date().toISOString() });
  }
  return { kind: 'written', receipt, deliveries };
}

/** One more than the highest id kept, so an id never repeats one a seed brought in. */
export function nextId(receipts: readonly Pick<Receipt, 'id'>[]): string {
  let highest = 0n;
  for (const r of receipts) if (/^\d{1,18}$/.test(r.id) && BigInt(r.id) > highest) highest = BigInt(r.id);
  return (highest + 1n).toString();
}

type Written = { ok: true; post: string; model: string } | { ok: false; failure: string; model: string };

/** Two attempts: the second told why the first was refused. */
async function write(
  config: RunnerConfig,
  deps: PassDeps,
  brain: BrainChoice,
  first: { system: string; user: string },
  promptOf: (refused?: string) => { system: string; user: string },
): Promise<Written> {
  let prompt = first;
  let failure = '';
  let model = brain.model;
  for (let attempt = 0; attempt < 2; attempt++) {
    let answer: ChatAnswer;
    try {
      answer = await deps.chat({ model: brain.model, ...prompt, maxTokens: config.model.maxTokens });
    } catch (error) {
      if (error instanceof KeyRefused) throw error;
      failure = error instanceof Error ? error.message : String(error);
      continue;
    }
    model = answer.model;
    const post = postFrom(answer.text);
    const problem = !post
      ? 'it wrote nothing'
      : post.length > config.posts.maxChars
        ? `it was ${post.length} characters, over ${config.posts.maxChars}`
        : ((postsToX(config) ? xTextProblem(post) : null) ?? (await deps.check?.(post)) ?? null);
    if (!problem) return { ok: true, post, model };
    failure = problem;
    prompt = promptOf(problem);
  }
  return { ok: false, failure, model };
}

export type { Moment };
