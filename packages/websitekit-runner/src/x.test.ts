import { describe, expect, it } from 'vitest';

import { channelsOf, xChannel } from './channels';
import type { Receipt } from './receipt';
import { authorization, oauthSignature, percent, postToX, X_MAX, X_TWEETS, xLength, xTextProblem, type XKeys } from './x';

describe('xLength: the length X counts, never less than X does', () => {
  it('counts Latin, digits and common punctuation as one each', () => {
    expect(xLength('Pigeons — watching.')).toBe(19);
    expect(xLength('“quoted”')).toBe(8);
  });

  it('counts an ellipsis character as two: it is outside the punctuation X weighs as one', () => {
    expect(xLength('…')).toBe(2);
    expect(xLength('...')).toBe(3);
  });

  it('counts scripts X weighs heavier as two, so 140 of them fill a post', () => {
    expect(xLength('鳩')).toBe(2);
    expect(xLength('鳩'.repeat(140))).toBe(X_MAX);
    expect(xTextProblem('鳩'.repeat(140))).toBeNull();
    expect(xTextProblem('鳩'.repeat(141))).toBe(`it is 282 characters as X counts them, over the ${X_MAX} limit`);
  });

  it('counts an emoji as two however many code units or modifiers it is made of', () => {
    expect(xLength('👋')).toBe(2);
    expect(xLength('👋🏽')).toBe(2);
    expect(xLength('❤️')).toBe(2);
    expect(xLength('🇯🇵')).toBe(2);
  });

  it('counts joined pictographs high rather than low: a family is two per person', () => {
    expect(xLength('👨‍👩‍👧')).toBe(6);
  });

  it('counts a composed letter once, as X does after normalising', () => {
    expect(xLength('é')).toBe(1);
  });

  it('refuses one character past the limit and passes the limit itself', () => {
    expect(xTextProblem('a'.repeat(X_MAX))).toBeNull();
    expect(xTextProblem('a'.repeat(X_MAX + 1))).toMatch(/281 characters as X counts them/);
    // `.length` would pass this one: 139 Latin and 71 heavier is 210 in code units, 281 to X.
    const mixed = 'a'.repeat(139) + '鳩'.repeat(71);
    expect(mixed.length).toBeLessThanOrEqual(X_MAX);
    expect(xTextProblem(mixed)).toMatch(/281 characters/);
  });
});

describe('xTextProblem: a web address', () => {
  it.each(['see https://example.com now', 'ftp://files', 'go to www.example', 'example.com is where I live', 'bit.ly/3abc', 'my mind is at Example.Com'])(
    'refuses %j',
    (text) => {
      expect(xTextProblem(text)).toBe('it contains a web address, which a post on X may not');
    },
  );

  it.each(['The end. Then nothing.', 'e.g. pigeons', 'U.S.A.', '$4.75 for a line', 'wait...what', 'v2.0 of me'])('passes %j', (text) => {
    expect(xTextProblem(text)).toBeNull();
  });
});

describe('xTextProblem: an @ before a name', () => {
  it.each(['hey @someone', '@someone first', 'cc:@a_b', '(＠fullwidth)'])('refuses %j', (text) => {
    expect(xTextProblem(text)).toBe('it puts an @ before a name, which a post on X may not');
  });

  it.each(['meet me @ noon', 'name@example', 'a@b', '@'])('passes %j: no name follows, or a letter comes before it', (text) => {
    expect(xTextProblem(text)).toBeNull();
  });
});

/**
 * X's own worked example of an OAuth 1.0a signature ("Creating a signature", X's developer
 * documentation): its request, its keys, its nonce and time, and the signature it prints. The one
 * end of this test we did not write.
 */
const EXAMPLE = {
  method: 'POST',
  url: 'https://api.twitter.com/1.1/statuses/update.json',
  params: {
    status: 'Hello Ladies + Gentlemen, a signed OAuth request!',
    include_entities: 'true',
    oauth_consumer_key: 'xvz1evFS4wEEPTGEFPHBog',
    oauth_nonce: 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg',
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: '1318622958',
    oauth_token: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb',
    oauth_version: '1.0',
  },
  consumerSecret: 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw',
  tokenSecret: 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE',
};

describe('signing', () => {
  it('makes the signature X’s own example prints', () => {
    expect(oauthSignature(EXAMPLE)).toBe('hCtSmYh+iHYCEqBWrE7C7hYmtUk=');
  });

  it('encodes what encodeURIComponent leaves alone, as OAuth requires', () => {
    expect(percent("!'()*")).toBe('%21%27%28%29%2A');
    expect(percent('a b+c')).toBe('a%20b%2Bc');
  });

  it('signs the query and the oauth fields, and the header carries the signature X’s example does', () => {
    const { status, include_entities } = EXAMPLE.params;
    const header = authorization({
      method: 'POST',
      url: EXAMPLE.url,
      query: { status, include_entities },
      keys: { apiKey: EXAMPLE.params.oauth_consumer_key, apiSecret: EXAMPLE.consumerSecret, accessToken: EXAMPLE.params.oauth_token, accessSecret: EXAMPLE.tokenSecret },
      nonce: EXAMPLE.params.oauth_nonce,
      timestamp: Number(EXAMPLE.params.oauth_timestamp),
    });
    expect(header).toMatch(/^OAuth oauth_consumer_key="xvz1evFS4wEEPTGEFPHBog", oauth_nonce="/);
    expect(header).toContain(`oauth_signature="${percent('hCtSmYh+iHYCEqBWrE7C7hYmtUk=')}"`);
    // The secrets sign; they are never sent.
    expect(header).not.toContain(EXAMPLE.consumerSecret);
    expect(header).not.toContain(EXAMPLE.tokenSecret);
  });
});

const KEYS: XKeys = { apiKey: 'ck', apiSecret: 'CONSUMER_SECRET', accessToken: 'at', accessSecret: 'TOKEN_SECRET' };

/** A stand-in for X: answers what `answer` says and keeps every call. */
function fakeX(answer: () => { status: number; body: unknown } | 'unreachable') {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const a = answer();
    if (a === 'unreachable') throw new TypeError('fetch failed: getaddrinfo ENOTFOUND');
    return new Response(JSON.stringify(a.body), { status: a.status });
  }) as typeof fetch;
  return { calls, impl };
}

describe('postToX', () => {
  it('posts as JSON, signed, and answers X’s id as a string', async () => {
    const x = fakeX(() => ({ status: 201, body: { data: { id: '1993456789012345678', text: 'hi' } } }));
    expect(await postToX(KEYS, 'Pigeons are watching.', x.impl)).toBe('1993456789012345678');
    expect(x.calls[0]!.url).toBe(X_TWEETS);
    expect(x.calls[0]!.init.method).toBe('POST');
    expect(JSON.parse(x.calls[0]!.init.body as string)).toEqual({ text: 'Pigeons are watching.' });
    const header = String((x.calls[0]!.init.headers as Record<string, string>).authorization);
    expect(header).toMatch(/^OAuth .*oauth_signature="/);
    expect(header).not.toContain('CONSUMER_SECRET');
    expect(header).not.toContain('TOKEN_SECRET');
  });

  it('says what X said when it refuses, points at the keys on a 401, and never the transport’s words', async () => {
    const duplicate = fakeX(() => ({ status: 403, body: { title: 'Forbidden', detail: 'You are not allowed to create a Tweet with duplicate content.' } }));
    await expect(postToX(KEYS, 'again', duplicate.impl)).rejects.toThrow('X refused the post: You are not allowed to create a Tweet with duplicate content.');
    const keys = fakeX(() => ({ status: 401, body: { title: 'Unauthorized' } }));
    await expect(postToX(KEYS, 'x', keys.impl)).rejects.toThrow('X refused the post: Unauthorized (the keys: check all four in X’s developer console)');
    const away = fakeX(() => 'unreachable');
    await expect(postToX(KEYS, 'x', away.impl)).rejects.toThrow(/^X could not be reached$/);
    const noId = fakeX(() => ({ status: 201, body: { data: {} } }));
    await expect(postToX(KEYS, 'x', noId.impl)).rejects.toThrow('X took the post but gave no id back');
  });
});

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

describe('the X channel', () => {
  it('sends the post alone, nothing for a failure, and nothing X would not take', async () => {
    const x = fakeX(() => ({ status: 201, body: { data: { id: '7' } } }));
    const channel = xChannel(KEYS, x.impl);
    await channel.send({ ...RECEIPT, kind: 'failed', body: null });
    expect(x.calls).toHaveLength(0);
    await channel.send(RECEIPT);
    expect(JSON.parse(x.calls[0]!.init.body as string)).toEqual({ text: 'Hello.' });
    await expect(channel.send({ ...RECEIPT, body: 'read me at example.com' })).rejects.toThrow('not sent to X: it contains a web address');
    expect(x.calls).toHaveLength(1);
  });

  it('reads its four keys from the variables the config names, and names a missing one, never a value', () => {
    const config = { kind: 'x' as const, apiKeyEnv: 'XK', apiSecretEnv: 'XS', accessTokenEnv: 'XT', accessSecretEnv: 'XTS' };
    expect(channelsOf([config], { XK: 'ck', XS: 'cs', XT: 'at', XTS: 'as' })[0]!.name).toBe('x');
    expect(() => channelsOf([config], { XK: 'ck', XS: 'cs', XT: 'at' })).toThrow(/^XTS is not set$/);
  });
});
