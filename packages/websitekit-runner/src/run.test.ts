import { describe, expect, it } from 'vitest';
import { mindHash, mindSection, promptTokensOf, thoughtsOf, type MindLine, type ModelPrices } from '@websitekit/sdk/agents';

import type { Channel } from './channels';
import { parseConfig, type RunnerConfig } from './config';
import { KeyRefused, type ChatAnswer } from './model';
import type { Receipt } from './receipt';
import { nextId, runPass, type PassDeps } from './run';
import type { BotSource } from './source';
import type { Store } from './store';
import { X_RULE } from './x';

const SITE = '0x5afe000000000000000000000000000000000b07' as const;
const COLLECTION = '0x64a20ace1a1b47865c83b1c571faad740de77f95' as const;
const T0 = new Date('2026-11-19T12:00:00Z');

function line(key: string, text: string | null, over: Partial<MindLine> = {}): MindLine {
  return { key, kind: 'text', open: false, label: key, text, source: 'chain', href: null, brain: null, contentHash: null, charged: 5n, holder: null, boughtAt: 0n, rented: false, ...over };
}
const brain = (model: string) => line('model', null, { kind: 'brain', label: 'My brain', brain: { provider: 'openrouter', model } });

/** A bot whose mind is whatever `lines` holds when read. */
function source(lines: { now: MindLine[] }): BotSource {
  return {
    chain: 46630,
    collection: COLLECTION,
    token: 3n,
    site: SITE,
    spec: { spec: 1, name: 'Gerald', frame: 'You are Gerald.', seats: [] } as never,
    specCid: 'bafkreispec',
    async read() {
      const section = mindSection('You are Gerald.', thoughtsOf(lines.now));
      return { mind: { lines: lines.now, atBlock: 1_234n }, section, mindHash: mindHash(section) };
    },
  };
}

function memory(): Store & { all: Receipt[]; deliveries: unknown[] } {
  const all: Receipt[] = [];
  const deliveries: unknown[] = [];
  return { all, deliveries, receipts: async () => [...all], append: async (r) => void all.push(r), delivered: async (d) => void deliveries.push(d) };
}

const PRICES: ModelPrices = new Map([
  ['cheap/model', { id: 'cheap/model', name: 'cheap', promptPrice: 1e-8, completionPrice: 1e-8, contextLength: 32_000, writesChat: true }],
  ['dear/model', { id: 'dear/model', name: 'dear', promptPrice: 1e-3, completionPrice: 1e-3, contextLength: 32_000, writesChat: true }],
]);

const parsed = parseConfig({
  bot: { chain: 46630, token: '3' },
  model: { endpoint: 'https://openrouter.ai/api/v1', keyEnv: 'K', provider: 'openrouter', default: 'own/model' },
  ceiling: { usdPerPost: 0.01, prices: 'openrouter' },
  posts: { everyHours: 6, maxChars: 40 },
});
const CONFIG = (parsed as { ok: true; config: RunnerConfig }).config;

function deps(over: Partial<PassDeps> & { lines: { now: MindLine[] }; answers?: Array<string | Error>; at?: { now: Date } }) {
  const answers = [...(over.answers ?? ['A post.'])];
  const calls: Array<{ model: string; system: string; user: string }> = [];
  const store = memory();
  const at = over.at ?? { now: T0 };
  const d: PassDeps = {
    source: source(over.lines),
    store,
    channels: [],
    chat: async (call): Promise<ChatAnswer> => {
      calls.push(call);
      const next = answers.shift() ?? 'Another post.';
      if (next instanceof Error) throw next;
      return { text: next, model: `${call.model}-as-served`, usage: { promptTokens: null, completionTokens: null, costUsd: null } };
    },
    prices: async () => PRICES,
    now: () => at.now,
    ...over,
  };
  return { d, calls, store, at };
}

describe('runPass', () => {
  it('posts at once the first time, keeps the receipt, and is not due again until the cadence', async () => {
    const lines = { now: [line('a', 'cats')] };
    const { d, store, at } = deps({ lines });
    const first = await runPass(CONFIG, d);
    expect(first.kind).toBe('written');
    expect(store.all).toHaveLength(1);
    expect(store.all[0]).toMatchObject({ id: '1', kind: 'scheduled', body: 'A post.', model: 'own/model-as-served', bot: SITE, token: { collection: COLLECTION, id: '3' }, block: '1234', spec: 'bafkreispec' });

    at.now = new Date(T0.getTime() + 6 * 3600_000 - 1000);
    expect(await runPass(CONFIG, d)).toEqual({ kind: 'not-due' });
    at.now = new Date(T0.getTime() + 6 * 3600_000);
    expect((await runPass(CONFIG, d)).kind).toBe('written');
  });

  it('records the mind’s hash as the chain’s mind section hashes, and the mind with no holder', async () => {
    const lines = { now: [line('a', 'cats', { holder: '0x1111111111111111111111111111111111111111' })] };
    const { d, store } = deps({ lines });
    await runPass(CONFIG, d);
    expect(store.all[0]!.mindHash).toBe(mindHash(mindSection('You are Gerald.', thoughtsOf(lines.now))));
    expect(JSON.stringify(store.all[0])).not.toContain('0x1111111111111111111111111111111111111111');
  });

  it('reacts to a line that changed, with the line before and after, and puts the mind section first in the prompt', async () => {
    const lines = { now: [line('a', 'cats')] };
    const { d, store, calls, at } = deps({ lines });
    await runPass(CONFIG, d);
    lines.now = [line('a', 'dogs')];
    at.now = new Date(T0.getTime() + 60_000);
    await runPass(CONFIG, d);
    expect(store.all[1]).toMatchObject({ kind: 'reaction', moment: { kind: 'reaction', key: 'a', before: 'cats', after: 'dogs' } });
    const section = mindSection('You are Gerald.', thoughtsOf(lines.now));
    expect(calls[1]!.system.startsWith(`${section}\n\n`)).toBe(true);
    expect(calls[1]!.user).toContain('<before>cats</before>');
    expect(calls[1]!.user).toContain('<post>A post.</post>');
  });

  it('writes with the brain line’s model under the ceiling, and falls back over it with the reason kept', async () => {
    const under = deps({ lines: { now: [line('a', 'x'), brain('cheap/model')] } });
    await runPass(CONFIG, under.d);
    expect(under.calls[0]!.model).toBe('cheap/model');
    expect(under.store.all[0]!.brain).toEqual({ asked: 'cheap/model', chosen: { provider: 'openrouter', model: 'cheap/model' }, refused: null });

    const over = deps({ lines: { now: [line('a', 'x'), brain('dear/model')] } });
    await runPass(CONFIG, over.d);
    expect(over.calls[0]!.model).toBe('own/model');
    expect(over.store.all[0]!.brain?.refused).toMatch(/over this runner’s ceiling of \$0\.01/);
  });

  it('prices the brain on the whole prompt it sends, the retry’s room included', async () => {
    const edge: ModelPrices = new Map([['edge/model', { id: 'edge/model', name: 'edge', promptPrice: 1e-6, completionPrice: 0, contextLength: 32_000, writesChat: true }]]);
    const lines = () => ({ now: [line('a', 'x'.repeat(500)), brain('edge/model')] });
    const seen = deps({ lines: lines(), prices: async () => edge });
    await runPass({ ...CONFIG, ceiling: { usdPerPost: 1, prices: 'openrouter' } }, seen.d);
    const sent = seen.calls[0]!;
    const cost = promptTokensOf(sent.system.length + sent.user.length + 200) * 1e-6;

    const at = deps({ lines: lines(), prices: async () => edge });
    await runPass({ ...CONFIG, ceiling: { usdPerPost: cost, prices: 'openrouter' } }, at.d);
    expect(at.calls[0]!.model).toBe('edge/model');
    const under = deps({ lines: lines(), prices: async () => edge });
    await runPass({ ...CONFIG, ceiling: { usdPerPost: cost * 0.999, prices: 'openrouter' } }, under.d);
    expect(under.calls[0]!.model).toBe('own/model');
  });

  it('refuses a post over the length, asks again saying why, and records a failure after the second', async () => {
    const long = 'x'.repeat(41);
    const once = deps({ lines: { now: [line('a', 'x')] }, answers: [long, 'Short now.'] });
    await runPass(CONFIG, once.d);
    expect(once.calls[1]!.user).toContain('refused: it was 41 characters, over 40');
    expect(once.store.all[0]).toMatchObject({ kind: 'scheduled', body: 'Short now.' });

    const twice = deps({ lines: { now: [line('a', 'x')] }, answers: [long, long] });
    await runPass(CONFIG, twice.d);
    expect(twice.store.all[0]).toMatchObject({ kind: 'failed', body: null, failure: 'it was 41 characters, over 40' });
  });

  it('takes a post of exactly the length', async () => {
    const exact = 'y'.repeat(40);
    const { d, store, calls } = deps({ lines: { now: [line('a', 'x')] }, answers: [exact] });
    await runPass(CONFIG, d);
    expect(calls).toHaveLength(1);
    expect(store.all[0]!.body).toBe(exact);
  });

  it('applies the runner’s own check after the length', async () => {
    const { d, store } = deps({ lines: { now: [line('a', 'x')] }, answers: ['Buy now', 'Fine.'], check: (post) => (post.includes('Buy') ? 'no selling' : null) });
    await runPass(CONFIG, d);
    expect(store.all[0]!.body).toBe('Fine.');
  });

  it('writes to X’s rules when a channel is X: tells the model, refuses what breaks them, and asks again', async () => {
    const x = parseConfig({
      bot: { chain: 46630, token: '3' },
      model: { endpoint: 'https://openrouter.ai/api/v1', keyEnv: 'K', provider: 'openrouter', default: 'own/model' },
      ceiling: { usdPerPost: 0.01, prices: 'openrouter' },
      channels: [{ kind: 'x', apiKeyEnv: 'XK', apiSecretEnv: 'XS', accessTokenEnv: 'XT', accessSecretEnv: 'XTS' }],
    });
    if (!x.ok) throw new Error(x.problems.join());
    const onX = deps({ lines: { now: [line('a', 'x')] }, answers: ['Find me at example.com', 'Find me in your mind.'], check: () => null });
    await runPass(x.config, onX.d);
    expect(onX.calls[0]!.system).toContain(X_RULE);
    expect(onX.calls[1]!.user).toContain('refused: it contains a web address, which a post on X may not');
    expect(onX.store.all[0]!.body).toBe('Find me in your mind.');

    // Off X, the same words are a post, and the model is never told X's rules.
    const off = deps({ lines: { now: [line('a', 'x')] }, answers: ['Find me at example.com'] });
    await runPass(CONFIG, off.d);
    expect(off.calls[0]!.system).not.toContain(X_RULE);
    expect(off.store.all[0]!.body).toBe('Find me at example.com');
  });

  it('stops on a refused key and records nothing, so the change is still there next pass', async () => {
    const { d, store } = deps({ lines: { now: [line('a', 'x')] }, answers: [new KeyRefused('the model key was refused (401): no')] });
    await expect(runPass(CONFIG, d)).rejects.toBeInstanceOf(KeyRefused);
    expect(store.all).toHaveLength(0);
  });

  it('keeps the receipt before sending, and a channel that fails is recorded without losing it', async () => {
    const order: string[] = [];
    const broken: Channel = {
      name: 'broken',
      send: async () => {
        order.push('send');
        throw new Error('down');
      },
    };
    const fine: Channel = { name: 'fine', send: async () => void order.push('fine') };
    const { d, store } = deps({ lines: { now: [line('a', 'x')] } });
    const append = store.append;
    store.append = async (r) => {
      order.push('kept');
      return append(r);
    };
    const result = await runPass(CONFIG, { ...d, store, channels: [broken, fine] });
    expect(order).toEqual(['kept', 'send', 'fine']);
    expect(result.kind === 'written' && result.deliveries).toEqual([
      { channel: 'broken', ok: false, error: 'down' },
      { channel: 'fine', ok: true, error: null },
    ]);
    expect(store.all).toHaveLength(1);
  });
});

describe('a seed', () => {
  /** A receipt another runner kept for this bot, read with `lines` as its mind. */
  function earlier(id: string, at: Date, words: string, body = `Earlier ${id}.`): Receipt {
    return {
      bot: SITE,
      token: { collection: COLLECTION, id: '3' },
      chain: 46630,
      id,
      kind: 'scheduled',
      body,
      failure: null,
      model: 'their/model',
      brain: null,
      spec: 'bafkreispec',
      block: '1000',
      mindHash: `0x${'cd'.repeat(32)}`,
      moment: { kind: 'scheduled' },
      at: at.toISOString(),
      mind: [{ key: 'a', label: 'a', kind: 'text', words, source: 'chain', price: '5', rented: false }],
    };
  }

  it('carries on from the seed: not due inside its cadence, and keeps it as its own', async () => {
    const seed = [earlier('87', new Date(T0.getTime() - 4 * 3600_000), 'cats'), earlier('90', new Date(T0.getTime() - 3600_000), 'cats')];
    const { d, store, calls } = deps({ lines: { now: [line('a', 'cats')] }, seed: async () => seed });
    expect(await runPass(CONFIG, d)).toEqual({ kind: 'not-due' });
    expect(calls).toHaveLength(0);
    expect(store.all.map((r) => r.id)).toEqual(['87', '90']);
  });

  it('reacts to a line changed since the seed’s last read, with what it said in the prompt, and numbers after it', async () => {
    const seed = [earlier('87', new Date(T0.getTime() - 3600_000), 'cats', 'I like cats.')];
    const { d, store, calls } = deps({ lines: { now: [line('a', 'dogs')] }, seed: async () => seed });
    await runPass(CONFIG, d);
    expect(store.all[1]).toMatchObject({ id: '88', kind: 'reaction', moment: { kind: 'reaction', key: 'a', before: 'cats', after: 'dogs' } });
    expect(calls[0]!.user).toContain('<post>I like cats.</post>');
  });

  it('is never asked once the runner has a receipt of its own', async () => {
    let asked = 0;
    const { d } = deps({ lines: { now: [line('a', 'cats')] }, seed: async () => (asked++, []) });
    await runPass(CONFIG, d);
    expect(asked).toBe(1);
    d.now = () => new Date(T0.getTime() + 7 * 3600_000);
    await runPass(CONFIG, d);
    expect(asked).toBe(1);
  });

  it('fails the pass, writing nothing, when the seed cannot be read', async () => {
    const { d, store, calls } = deps({ lines: { now: [line('a', 'cats')] }, seed: async () => Promise.reject(new Error('the seed answered 503')) });
    await expect(runPass(CONFIG, d)).rejects.toThrow('the seed answered 503');
    expect(store.all).toHaveLength(0);
    expect(calls).toHaveLength(0);
  });

  it('posts at once from an empty seed, as from nothing', async () => {
    const { d, store } = deps({ lines: { now: [line('a', 'cats')] }, seed: async () => [] });
    await runPass(CONFIG, d);
    expect(store.all.map((r) => r.id)).toEqual(['1']);
  });
});

describe('nextId', () => {
  it('is one more than the highest id, whatever their order', () => {
    expect(nextId([])).toBe('1');
    expect(nextId([{ id: '1' }, { id: '2' }])).toBe('3');
    expect(nextId([{ id: '140' }, { id: '87' }])).toBe('141');
  });
});

