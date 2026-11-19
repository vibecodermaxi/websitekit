import { nextMoment, promptTokensOf, type ModelPrices, type Moment } from '@websitekit/sdk/agents';

import { chooseBrain, type BrainChoice } from './brain';
import type { Channel } from './channels';
import type { RunnerConfig } from './config';
import { KeyRefused, type ChatAnswer } from './model';
import { buildPrompt, postFrom, RECENT_POSTS } from './prompt';
import { lastRunOf, mindOf, type Receipt } from './receipt';
import type { BotSource } from './source';
import { recentPosts, type Store } from './store';

/**
 * One pass of the runner: read the mind at the head, decide whether a post is due (the SDK's
 * `nextMoment`, the rule every runner shares), choose the brain under the ceiling, write,
 * keep the receipt, then send it to every channel.
 *
 * A model that cannot write a post twice is recorded as a `failed` receipt, which moves the schedule
 * as a post does, so the same change is not retried every pass. A refused KEY records nothing and
 * stops the pass: no prompt fixes it, and a failed receipt would swallow the change it was for.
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
}

export type PassResult =
  | { kind: 'not-due' }
  | { kind: 'written'; receipt: Receipt; deliveries: Array<{ channel: string; ok: boolean; error: string | null }> };

/** Room for the retry's sentence, so the brain priced is never under what is sent. */
const RETRY_CHARS = 200;

export async function runPass(config: RunnerConfig, deps: PassDeps): Promise<PassResult> {
  const read = await deps.source.read();
  const receipts = await deps.store.receipts();
  const last = receipts[receipts.length - 1] ?? null;
  const now = deps.now();
  const moment = nextMoment(read.mind.lines, lastRunOf(last), config.posts.everyHours * 3600, now);
  if (!moment) return { kind: 'not-due' };

  const recent = recentPosts(receipts, RECENT_POSTS);
  const promptOf = (refused?: string) =>
    buildPrompt({ section: read.section, recent, moment, now, maxChars: config.posts.maxChars, rules: config.posts.rules, refused });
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
    id: String(receipts.length + 1),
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
        : ((await deps.check?.(post)) ?? null);
    if (!problem) return { ok: true, post, model };
    failure = problem;
    prompt = promptOf(problem);
  }
  return { ok: false, failure, model };
}

export type { Moment };
