import { describe, expect, it } from 'vitest';

import { readSeed, seedReceipts } from './seed';

const BOT = {
  chain: 4663,
  collection: '0xe32dd6c1a1bcbf2e3f85ce03927d91c9755b5902',
  token: 1n,
  site: '0x2f2e0ef36e5288c404f62c3dfb18d7f8926d9349',
} as const;

/** A receipt as a site serving bots publishes one: addresses in its own case, an extra field. */
function published(id: string, at: string, over: Record<string, unknown> = {}) {
  return {
    bot: '0x2F2E0ef36e5288c404f62c3dfb18d7f8926d9349',
    token: { collection: '0xE32dd6c1a1bcbf2e3f85ce03927d91c9755b5902', id: '1' },
    chain: 4663,
    id,
    kind: 'scheduled',
    body: `Post ${id}.`,
    failure: null,
    model: 'deepseek/flash',
    brain: null,
    spec: 'bafkreispec',
    block: '123',
    mindHash: `0x${'ab'.repeat(32)}`,
    moment: { kind: 'scheduled' },
    at,
    mind: [{ key: 'who-i-am', label: 'Who I am', kind: 'text', words: 'An onchain mind.', source: 'chain', price: '10000000', rented: false }],
    drewOn: [],
    ...over,
  };
}

const read = (raw: unknown) => seedReceipts(raw, BOT);
const problem = (raw: unknown) => {
  const r = read(raw);
  return r.ok ? null : r.problem;
};

describe('seedReceipts', () => {
  it('keeps this bot’s receipts as this runner’s own, oldest first, without what a runner does not keep', () => {
    const r = read([published('90', '2026-11-26T13:00:00Z'), published('87', '2026-11-26T07:00:00.000Z')]);
    if (!r.ok) throw new Error(r.problem);
    expect(r.receipts.map((x) => x.id)).toEqual(['87', '90']);
    expect(r.receipts[0]).toEqual({
      bot: '0x2F2E0ef36e5288c404f62c3dfb18d7f8926d9349',
      token: { collection: '0xE32dd6c1a1bcbf2e3f85ce03927d91c9755b5902', id: '1' },
      chain: 4663,
      id: '87',
      kind: 'scheduled',
      body: 'Post 87.',
      failure: null,
      model: 'deepseek/flash',
      brain: null,
      spec: 'bafkreispec',
      block: '123',
      mindHash: `0x${'ab'.repeat(32)}`,
      moment: { kind: 'scheduled' },
      at: '2026-11-26T07:00:00.000Z',
      mind: [{ key: 'who-i-am', label: 'Who I am', kind: 'text', words: 'An onchain mind.', source: 'chain', price: '10000000', rented: false }],
    });
  });

  it('takes a reaction with its moment, and a brain or moment the other runner did not record as null', () => {
    const reaction = published('5', '2026-11-26T10:00:00Z', { kind: 'reaction', moment: { kind: 'reaction', key: 'how-i-talk', label: 'How I talk', before: null, after: 'Long.' } });
    const unrecorded = published('6', '2026-11-26T11:00:00Z', { brain: undefined, moment: undefined, failure: undefined });
    const r = read([reaction, unrecorded]);
    if (!r.ok) throw new Error(r.problem);
    expect(r.receipts[0]!.moment).toEqual({ kind: 'reaction', key: 'how-i-talk', label: 'How I talk', before: null, after: 'Long.' });
    expect(r.receipts[1]).toMatchObject({ brain: null, moment: null, failure: null });
  });

  it('starts from nothing when the other runner has no receipts', () => {
    expect(read([])).toEqual({ ok: true, receipts: [] });
  });

  it('refuses another bot’s receipts, by its lines, its token, its collection or its chain', () => {
    expect(problem([published('1', '2026-11-26T00:00:00Z', { bot: `0x${'1'.repeat(40)}` })])).toMatch(/another bot’s/);
    expect(problem([published('1', '2026-11-26T00:00:00Z', { token: { collection: BOT.collection, id: '2' } })])).toMatch(/another bot’s/);
    expect(problem([published('1', '2026-11-26T00:00:00Z', { token: { collection: `0x${'2'.repeat(40)}`, id: '1' } })])).toMatch(/another bot’s/);
    expect(problem([published('1', '2026-11-26T00:00:00Z', { chain: 46630 })])).toMatch(/chain 46630/);
  });

  it('refuses the whole seed when one receipt is wrong, so a pass never starts from part of it', () => {
    expect(problem([published('1', '2026-11-26T00:00:00Z'), published('2', '2026-11-26T01:00:00Z', { bot: `0x${'1'.repeat(40)}` })])).toMatch(/^receipt 2:/);
    expect(problem([published('1', '2026-11-26T00:00:00Z'), published('1', '2026-11-26T01:00:00Z')])).toMatch(/there twice/);
  });

  it('refuses what is not a receipt', () => {
    expect(problem({ receipts: [] })).toMatch(/not a list/);
    expect(problem([published('x', '2026-11-26T00:00:00Z')])).toMatch(/id is not a number/);
    expect(problem([published('1', '2026-11-26T00:00:00Z', { kind: 'reply' })])).toMatch(/kind/);
    expect(problem([published('1', '2026-11-26T00:00:00Z', { body: null })])).toMatch(/a post has no body/);
    expect(problem([published('1', '2026-11-26T00:00:00Z', { kind: 'failed' })])).toMatch(/a failed attempt has a body/);
    expect(read([published('1', '2026-11-26T00:00:00Z', { kind: 'failed', body: null, failure: 'it wrote nothing' })]).ok).toBe(true);
    expect(problem([published('1', 'yesterday')])).toMatch(/time/);
    expect(problem([published('1', '2026-11-26T00:00:00Z', { mindHash: '0x12' })])).toMatch(/mind hash/);
    expect(problem([published('1', '2026-11-26T00:00:00Z', { mind: [{ key: 'a' }] })])).toMatch(/a line of its mind/);
    expect(problem([published('1', '2026-11-26T00:00:00Z', { moment: { kind: 'reaction' } })])).toMatch(/moment/);
  });
});

describe('readSeed', () => {
  const answering = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it('reads the receipts at the address', async () => {
    const receipts = await readSeed('https://example.org/seed', BOT, answering(200, [published('7', '2026-11-26T00:00:00Z')]));
    expect(receipts.map((r) => r.id)).toEqual(['7']);
  });

  it('fails with the answer’s status, or with why the receipts are not this bot’s', async () => {
    await expect(readSeed('https://example.org/seed', BOT, answering(404, { error: 'not found' }))).rejects.toThrow('the seed answered 404');
    await expect(readSeed('https://example.org/seed', BOT, answering(200, [published('7', '2026-11-26T00:00:00Z', { chain: 1 })]))).rejects.toThrow(
      /not this bot’s receipts: receipt 1: it is on chain 1/,
    );
  });
});
