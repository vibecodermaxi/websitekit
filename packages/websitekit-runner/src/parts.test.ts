import { createHmac } from 'node:crypto';
import { mkdtemp, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';
import { sha256 } from 'viem';
import { contentHashToCid } from '@websitekit/sdk';

import { telegramChannel, webhookChannel } from './channels';
import { checkReceipt } from './check';
import { chat, KeyRefused } from './model';
import { postFrom } from './prompt';
import type { Receipt } from './receipt';
import { ipfsFetcher, type BotSource } from './source';
import { fileStore, recentPosts, withLock } from './store';

const RECEIPT = {
  bot: '0x5afe000000000000000000000000000000000b07',
  token: { collection: '0x64a20ace1a1b47865c83b1c571faad740de77f95', id: '3' },
  chain: 46630,
  id: '1',
  kind: 'scheduled',
  body: 'Hello.',
  failure: null,
  model: 'm',
  brain: { asked: 'm', chosen: null, refused: null },
  spec: 'bafkreispec',
  block: '100',
  mindHash: `0x${'ab'.repeat(32)}`,
  moment: { kind: 'scheduled' },
  at: '2026-11-19T12:00:00.000Z',
  mind: [],
} as Receipt;

describe('channels', () => {
  it('signs a webhook body so the receiver can check it came from this runner', async () => {
    let seen: { body: string; sig: string } | null = null;
    const fake = (async (_url: string, init: RequestInit) => {
      seen = { body: init.body as string, sig: (init.headers as Record<string, string>)['x-websitekit-signature']! };
      return new Response('ok');
    }) as typeof fetch;
    await webhookChannel('https://example.org/hook', 'whsec', fake).send(RECEIPT);
    expect(seen!.sig).toBe(`sha256=${createHmac('sha256', 'whsec').update(seen!.body).digest('hex')}`);
    expect(JSON.parse(seen!.body)).toEqual(RECEIPT);
  });

  it('sends Telegram the post alone, nothing for a failure, and never says its token', async () => {
    const sent: string[] = [];
    const fake = (async (_url: string, init: RequestInit) => {
      sent.push(init.body as string);
      return new Response(JSON.stringify({ ok: false, description: 'Bad Request: chat not found' }), { status: 400 });
    }) as typeof fetch;
    const channel = telegramChannel('123:SECRET', '@a_channel', fake);
    await channel.send({ ...RECEIPT, kind: 'failed', body: null });
    expect(sent).toHaveLength(0);
    const error = await channel.send(RECEIPT).catch((e: Error) => e);
    expect((error as Error).message).toBe('Telegram refused sendMessage: Bad Request: chat not found');
    expect((error as Error).message).not.toContain('SECRET');
    expect(JSON.parse(sent[0]!)).toMatchObject({ chat_id: '@a_channel', text: 'Hello.' });
  });
});

describe('chat', () => {
  it('reads an OpenAI-shaped answer and the model that served it', async () => {
    const fake = (async () => new Response(JSON.stringify({ model: 'served/model', choices: [{ message: { content: ' Hi. ' } }], usage: { prompt_tokens: 9, completion_tokens: 2, cost: 0.0001 } }))) as typeof fetch;
    const answer = await chat({ endpoint: 'https://x.example/v1/', apiKey: 'k', model: 'asked/model', system: 's', user: 'u', maxTokens: 50 }, fake);
    expect(answer).toEqual({ text: ' Hi. ', model: 'served/model', usage: { promptTokens: 9, completionTokens: 2, costUsd: 0.0001 } });
  });

  it('tells a refused key from any other failure, in the provider’s words', async () => {
    const answer = (status: number) => (async () => new Response(JSON.stringify({ error: { message: 'nope' } }), { status })) as typeof fetch;
    const call = { endpoint: 'https://x.example/v1', apiKey: 'k', model: 'm', system: 's', user: 'u', maxTokens: 50 };
    await expect(chat(call, answer(401))).rejects.toBeInstanceOf(KeyRefused);
    await expect(chat(call, answer(402))).rejects.toBeInstanceOf(KeyRefused);
    const other = await chat(call, answer(500)).catch((e: Error) => e);
    expect(other).not.toBeInstanceOf(KeyRefused);
    expect((other as Error).message).toBe('the model endpoint answered 500: nope');
  });
});

describe('postFrom', () => {
  it('trims, and takes off one pair of wrapping quotation marks', () => {
    expect(postFrom('  "Hello there."  ')).toBe('Hello there.');
    expect(postFrom('“Hello.”')).toBe('Hello.');
    expect(postFrom('He said "no" to it')).toBe('He said "no" to it');
  });
});

describe('ipfsFetcher', () => {
  it('returns bytes only when they hash to the address, trying the next gateway otherwise', async () => {
    const good = new TextEncoder().encode('{"kind":"text"}');
    const cid = contentHashToCid(sha256(good));
    const asked: string[] = [];
    const fake = (async (url: string) => {
      asked.push(url);
      return new Response(url.startsWith('https://liar.example') ? new TextEncoder().encode('substituted') : good);
    }) as typeof fetch;
    expect(await ipfsFetcher(['https://liar.example/ipfs', 'https://honest.example/ipfs/'], fake)(cid)).toEqual(good);
    expect(asked).toEqual([`https://liar.example/ipfs/${cid}`, `https://honest.example/ipfs/${cid}`]);
    expect(await ipfsFetcher(['https://liar.example/ipfs/'], fake)(cid)).toBeNull();
  });
});

describe('the store', () => {
  it('keeps receipts in order, and hands back recent posts newest first without failures', async () => {
    const store = fileStore(await mkdtemp(path.join(tmpdir(), 'runner-')));
    expect(await store.receipts()).toEqual([]);
    await store.append({ ...RECEIPT, id: '1', body: 'first' });
    await store.append({ ...RECEIPT, id: '2', kind: 'failed', body: null });
    await store.append({ ...RECEIPT, id: '3', body: 'third' });
    const all = await store.receipts();
    expect(all.map((r) => r.id)).toEqual(['1', '2', '3']);
    expect(recentPosts(all, 10)).toEqual(['third', 'first']);
    expect(recentPosts(all, 1)).toEqual(['third']);
  });

  it('lets one pass hold the lock, and takes over a lock left by a run that died', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'runner-'));
    const inner = await withLock(dir, async () => withLock(dir, async () => 'second'));
    expect(inner).toEqual({ value: null });
    await writeFile(path.join(dir, 'lock'), '999');
    expect(await withLock(dir, async () => 'blocked')).toBeNull();
    const old = new Date(Date.now() - 11 * 60_000);
    await utimes(path.join(dir, 'lock'), old, old);
    expect(await withLock(dir, async () => 'taken')).toEqual({ value: 'taken' });
  });
});

describe('checkReceipt', () => {
  const source = (hash: string): BotSource =>
    ({
      chain: 46630,
      collection: RECEIPT.token.collection,
      token: 3n,
      site: RECEIPT.bot,
      specCid: 'bafkreispec',
      spec: {} as never,
      read: async (block?: bigint) => {
        expect(block).toBe(100n);
        return { mind: { lines: [], atBlock: 100n }, section: '', mindHash: hash as `0x${string}` };
      },
    }) as BotSource;

  it('passes a receipt whose mind rebuilds to its hash at its block, and fails one that does not', async () => {
    expect(await checkReceipt(RECEIPT, source(RECEIPT.mindHash))).toEqual({ id: '1', block: '100', ok: true, problem: null });
    const bad = await checkReceipt(RECEIPT, source(`0x${'cd'.repeat(32)}`));
    expect(bad.ok).toBe(false);
    expect(bad.problem).toMatch(/hashes to 0xcdcd/);
  });

  it('refuses a receipt of another bot, or naming another spec, before reading anything', async () => {
    const never = { ...source(RECEIPT.mindHash), read: async () => Promise.reject(new Error('read')) } as BotSource;
    expect((await checkReceipt({ ...RECEIPT, token: { ...RECEIPT.token, id: '4' } }, never)).problem).toBe('it is a receipt of another bot');
    expect((await checkReceipt({ ...RECEIPT, spec: 'bafkreiother' }, never)).problem).toMatch(/names the spec bafkreiother/);
  });
});
