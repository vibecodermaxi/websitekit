import { createHmac, randomBytes } from 'node:crypto';

/**
 * Posting to X: what a post may be there, and the OAuth 1.0a signature X's API v2 takes. Its own
 * entry (`@websitekit/runner/x`), so a server that speaks to X for a bot of its own uses these rules
 * and this signature rather than a copy of them.
 *
 * **What a post may be.** Three rules, each X's own and none a judgement of what the bot says:
 *
 * - **No web address.** X turns one into a link, and X charges more for a post with a link than for
 *   one without. A line's words can ask for one; the post refuses.
 * - **No @ before a name.** Unsolicited automated mentions are what X's automation rules suspend an
 *   account for.
 * - **280 as X counts them**, which is not `.length`: X counts most scripts outside Latin and every
 *   emoji as two (twitter-text's weighted length). Counted HIGH where unsure, never low: a post refused
 *   here is written again by the model; a post refused by X is lost.
 *
 * **Signed as the account itself**: the app's key and secret and the account's own access token and
 * secret, made once in X's developer console. They do not expire. A secret is never sent, only the
 * signature it makes.
 */

export const X_MAX = 280;

/** What the model is told when its post goes out on X, so it writes it the first time. */
export const X_RULE = 'It goes out on X: never a link or a web address, and never an @ in front of a name.';

/**
 * The code points X weighs as one (twitter-text v3: Latin through Georgian and Hangul Jamo, and the
 * general punctuation X lists). Everything else weighs two.
 */
const LIGHT: ReadonlyArray<readonly [number, number]> = [
  [0x0000, 0x10ff],
  [0x2000, 0x200d],
  [0x2010, 0x201f],
  [0x2032, 0x2037],
];

const EMOJI = /\p{Extended_Pictographic}/gu;
const FLAG = /\p{Regional_Indicator}/u;

const graphemes = new Intl.Segmenter('en', { granularity: 'grapheme' });

function weightOf(codePoint: number): number {
  return LIGHT.some(([from, to]) => codePoint >= from && codePoint <= to) ? 1 : 2;
}

/**
 * The length X counts. An emoji is two, as X counts it; a sequence of several pictographs joined
 * into one (a family) is two per pictograph, which is more than X counts — high, never low.
 */
export function xLength(text: string): number {
  let length = 0;
  for (const { segment } of graphemes.segment(text.normalize('NFC'))) {
    const pictographs = segment.match(EMOJI)?.length ?? 0;
    if (pictographs > 0) length += 2 * pictographs;
    else if (FLAG.test(segment)) length += 2;
    else for (const char of segment) length += weightOf(char.codePointAt(0)!);
  }
  return length;
}

/**
 * Anything X would make a link of: an address with its scheme, or a name with a dot and a word
 * after it (`example.com`, `bit.ly`, `www.example`). Wider than X's own list of endings (`Node.js`
 * is refused here and not linked there): a refusal costs a rewrite, a link costs more than a post.
 */
const WEB_ADDRESS = /[a-z][a-z0-9+.-]*:\/\/|[\p{L}\p{N}][\p{L}\p{N}-]*\.\p{L}{2,}(?![\p{L}\p{N}])/iu;

/**
 * A mention as X reads one: an @ (or the full-width ＠) not straight after a letter, digit or the
 * marks X refuses there, then a name of one to fifteen letters, digits or underscores. An email
 * address is not one (a letter comes before its @); its domain is refused as a web address.
 */
const MENTION = /(?:^|[^A-Za-z0-9_!#$%&*@＠])[@＠][A-Za-z0-9_]{1,15}/u;

/** Why X would not have this, in words the model is told on its retry; null when it may go out. */
export function xTextProblem(text: string): string | null {
  if (WEB_ADDRESS.test(text)) return 'it contains a web address, which a post on X may not';
  if (MENTION.test(text)) return 'it puts an @ before a name, which a post on X may not';
  const length = xLength(text);
  if (length > X_MAX) return `it is ${length} characters as X counts them, over the ${X_MAX} limit`;
  return null;
}

// ---------------------------------------------------------------------------
// Signing
// ---------------------------------------------------------------------------

/** An account's four keys, named as X's developer console names them. */
export interface XKeys {
  apiKey: string;
  apiSecret: string;
  accessToken: string;
  accessSecret: string;
}

/** RFC 3986 percent-encoding, which OAuth 1.0a signs with: `encodeURIComponent` leaves `!'()*` alone. */
export function percent(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * OAuth 1.0a's HMAC-SHA1 signature (RFC 5849 §3.4): the method, the address without its query, and
 * every query, form and `oauth_` parameter, encoded, sorted and joined. A JSON body is not signed.
 */
export function oauthSignature(input: {
  method: string;
  url: string;
  params: Record<string, string>;
  consumerSecret: string;
  tokenSecret: string;
}): string {
  const pairs = Object.entries(input.params)
    .map(([k, v]) => [percent(k), percent(v)] as const)
    .sort(([ak, av], [bk, bv]) => (ak < bk ? -1 : ak > bk ? 1 : av < bv ? -1 : av > bv ? 1 : 0));
  const base = [input.method.toUpperCase(), percent(input.url), percent(pairs.map(([k, v]) => `${k}=${v}`).join('&'))].join('&');
  return createHmac('sha1', `${percent(input.consumerSecret)}&${percent(input.tokenSecret)}`).update(base).digest('base64');
}

/** The `Authorization` header for one call. `nonce` and `timestamp` are for a test's fixed vector only. */
export function authorization(input: {
  method: string;
  url: string;
  query: Record<string, string>;
  keys: XKeys;
  nonce?: string;
  timestamp?: number;
}): string {
  const oauth: Record<string, string> = {
    oauth_consumer_key: input.keys.apiKey,
    oauth_nonce: input.nonce ?? randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(input.timestamp ?? Math.floor(Date.now() / 1000)),
    oauth_token: input.keys.accessToken,
    oauth_version: '1.0',
  };
  const signature = oauthSignature({
    method: input.method,
    url: input.url,
    params: { ...input.query, ...oauth },
    consumerSecret: input.keys.apiSecret,
    tokenSecret: input.keys.accessSecret,
  });
  const header = Object.entries({ ...oauth, oauth_signature: signature })
    .map(([k, v]) => `${percent(k)}="${percent(v)}"`)
    .join(', ');
  return `OAuth ${header}`;
}

export const X_TWEETS = 'https://api.x.com/2/tweets';

/**
 * One post on the account the keys are, and X's id for it as a string (X's ids pass 2^53). A refusal
 * throws a sentence of ours with X's own words in it, never a header or a key.
 */
export async function postToX(keys: XKeys, text: string, fetchImpl: typeof fetch = fetch): Promise<string> {
  let response: Response;
  try {
    response = await fetchImpl(X_TWEETS, {
      method: 'POST',
      headers: { authorization: authorization({ method: 'POST', url: X_TWEETS, query: {}, keys }), 'content-type': 'application/json' },
      body: JSON.stringify({ text }),
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    throw new Error('X could not be reached');
  }
  const said = (await response.json().catch(() => null)) as {
    data?: { id?: unknown };
    title?: unknown;
    detail?: unknown;
    errors?: Array<{ message?: unknown; detail?: unknown }>;
  } | null;
  if (response.ok) {
    const id = said?.data?.id;
    if (typeof id === 'string' && /^\d{1,20}$/.test(id)) return id;
    throw new Error('X took the post but gave no id back');
  }
  const words = String(said?.detail ?? said?.title ?? said?.errors?.[0]?.message ?? said?.errors?.[0]?.detail ?? '').slice(0, 200);
  const keysWrong = response.status === 401 ? ' (the keys: check all four in X’s developer console)' : '';
  throw new Error(`X refused the post: ${words || `HTTP ${response.status}`}${keysWrong}`);
}
