import type { Address } from 'viem';
import { MODEL_LISTS, type PricedProvider } from '@websitekit/sdk/agents';

import { X_MAX } from './x';

/**
 * A runner's configuration: which bot, which chain, which model endpoint and key, what the brain
 * seat may cost, how often to post, where posts go and where receipts are kept. Read from one JSON
 * file and parsed strictly, as a bot's spec is: an unknown field is refused, so a typo is an error
 * rather than a setting silently ignored.
 *
 * **Or from `WEBSITEKIT_` environment variables** (`configFromEnv`), for a host where a file is
 * awkward to put: the same settings, built into the same object and parsed by the same
 * `parseConfig`, and an unknown `WEBSITEKIT_` variable refused as an unknown field is.
 *
 * **Secrets are never in the file.** It names the environment variable that holds each one
 * (`keyEnv`, `tokenEnv`, `secretEnv`, an X channel's four), so the file can be committed and shared.
 *
 * **The ceiling has no default.** A bot's brain seat lets whoever holds that line choose the model
 * this runner pays for; a runner that did not say what it will pay would pay whatever they chose.
 */

/** What the brain seat may cost this runner. */
export type Ceiling =
  /** Any model on the runner's provider costing at most this per post, priced from that provider's own list. */
  | { usdPerPost: number; prices: PricedProvider }
  /** Only these models, by the provider's id: for a provider with no price list, or a local model. */
  | { models: string[] };

export type ChannelConfig =
  | { kind: 'stdout' }
  /** Each receipt, POSTed as JSON; signed when a secret is named. */
  | { kind: 'webhook'; url: string; secretEnv: string | null }
  /** Each post, sent by the runner's own Telegram bot to a chat or channel it can post in. */
  | { kind: 'telegram'; tokenEnv: string; chat: string }
  /**
   * Each post, on the X account whose keys these variables hold. Every post the runner writes then
   * keeps to X's rules (`xTextProblem`), whichever channels it also goes to.
   */
  | { kind: 'x'; apiKeyEnv: string; apiSecretEnv: string; accessTokenEnv: string; accessSecretEnv: string };

/** The four variables an X channel names, as X's developer console names the keys. */
const X_KEY_FIELDS = ['apiKeyEnv', 'apiSecretEnv', 'accessTokenEnv', 'accessSecretEnv'] as const;

/** Whether its posts go out on X, so every post is written to X's rules. */
export function postsToX(config: Pick<RunnerConfig, 'channels'>): boolean {
  return config.channels.some((c) => c.kind === 'x');
}

export interface RunnerConfig {
  bot: {
    chain: number;
    /** Its token in the Agents collection, or its lines' address: exactly one. */
    token: bigint | null;
    site: Address | null;
    /** The collection; the chain's own when absent. */
    collection: Address | null;
  };
  /** A JSON-RPC endpoint for the chain; the chain's public one when absent. */
  rpc: string | null;
  /**
   * Instead, the variable holding it: a keyed endpoint is a secret. `check` on an older receipt needs
   * one that answers for old blocks (an archive node); a public endpoint may not.
   */
  rpcEnv: string | null;
  /** IPFS gateways, tried in order. Every byte is checked against its address whichever answers. */
  ipfs: string[];
  model: {
    /** An OpenAI-shaped API's base, e.g. `https://openrouter.ai/api/v1`; `/chat/completions` is added. */
    endpoint: string;
    /** The variable holding the API key; null for an endpoint that needs none (a local model). */
    keyEnv: string | null;
    /** The provider a brain seat must name for this runner to run its model, e.g. `openrouter`. */
    provider: string;
    /** The runner's own model: what writes when the brain seat names nothing this runner will pay for. */
    default: string;
    /** The longest answer asked for. Also what a post is priced at. */
    maxTokens: number;
  };
  ceiling: Ceiling;
  posts: {
    everyHours: number;
    maxChars: number;
    /** The runner's own rules, added after the mind section and the length. */
    rules: string | null;
  };
  channels: ChannelConfig[];
  /** Where receipts are kept. Relative to the config file. They are also the runner's memory. */
  state: string;
  /**
   * Receipts to start from while `state` holds none: an address answering this bot's earlier
   * receipts as a JSON list, e.g. another runner's. Null starts from nothing. `readSeed`.
   */
  seed: string | null;
}

export const DEFAULT_GATEWAYS = ['https://gateway.pinata.cloud/ipfs/', 'https://ipfs.io/ipfs/', 'https://dweb.link/ipfs/'];

type Parsed = { ok: true; config: RunnerConfig } | { ok: false; problems: string[] };

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function unknownFields(o: Record<string, unknown>, known: string[], where: string, problems: string[]) {
  for (const k of Object.keys(o)) if (!known.includes(k)) problems.push(`${where}.${k} is not a setting`);
}

export function parseConfig(raw: unknown): Parsed {
  const problems: string[] = [];
  if (!isObject(raw)) return { ok: false, problems: ['the config must be a JSON object'] };
  unknownFields(raw, ['bot', 'rpc', 'rpcEnv', 'ipfs', 'model', 'ceiling', 'posts', 'channels', 'state', 'seed'], 'config', problems);

  // The bot.
  const bot = isObject(raw.bot) ? raw.bot : {};
  if (!isObject(raw.bot)) problems.push('bot is required: { "chain", and "token" or "site" }');
  unknownFields(bot, ['chain', 'token', 'site', 'collection'], 'bot', problems);
  const chain = bot.chain;
  if (!Number.isSafeInteger(chain) || (chain as number) <= 0) problems.push('bot.chain must be a chain id');
  let token: bigint | null = null;
  if (bot.token !== undefined) {
    if ((typeof bot.token === 'string' && /^\d{1,78}$/.test(bot.token)) || (Number.isSafeInteger(bot.token) && (bot.token as number) >= 0)) {
      token = BigInt(bot.token as string | number);
    } else problems.push('bot.token must be a whole number, as a string');
  }
  const site = bot.site === undefined ? null : typeof bot.site === 'string' && ADDRESS.test(bot.site) ? (bot.site as Address) : null;
  if (bot.site !== undefined && !site) problems.push('bot.site must be an address');
  if ((token === null) === (bot.site === undefined)) problems.push('bot needs exactly one of "token" and "site"');
  const collection =
    bot.collection === undefined ? null : typeof bot.collection === 'string' && ADDRESS.test(bot.collection) ? (bot.collection as Address) : null;
  if (bot.collection !== undefined && !collection) problems.push('bot.collection must be an address');

  // Where it reads from.
  const rpc = raw.rpc === undefined ? null : typeof raw.rpc === 'string' && /^https?:\/\//.test(raw.rpc) ? raw.rpc : null;
  if (raw.rpc !== undefined && !rpc) problems.push('rpc must be an http(s) address');
  const rpcEnv = raw.rpcEnv === undefined ? null : typeof raw.rpcEnv === 'string' && ENV_NAME.test(raw.rpcEnv) ? raw.rpcEnv : null;
  if (raw.rpcEnv !== undefined && !rpcEnv) problems.push('rpcEnv must name an environment variable');
  if (raw.rpc !== undefined && raw.rpcEnv !== undefined) problems.push('give rpc or rpcEnv, not both');
  let ipfs = DEFAULT_GATEWAYS;
  if (raw.ipfs !== undefined) {
    if (Array.isArray(raw.ipfs) && raw.ipfs.length > 0 && raw.ipfs.every((g) => typeof g === 'string' && /^https?:\/\//.test(g))) ipfs = raw.ipfs as string[];
    else problems.push('ipfs must be a list of gateway addresses, e.g. "https://ipfs.io/ipfs/"');
  }

  // The model.
  const model = isObject(raw.model) ? raw.model : {};
  if (!isObject(raw.model)) problems.push('model is required: { "endpoint", "provider", "default" }');
  unknownFields(model, ['endpoint', 'keyEnv', 'provider', 'default', 'maxTokens'], 'model', problems);
  if (!(typeof model.endpoint === 'string' && /^https?:\/\//.test(model.endpoint))) problems.push('model.endpoint must be an http(s) address');
  if (model.keyEnv !== undefined && !(typeof model.keyEnv === 'string' && ENV_NAME.test(model.keyEnv))) {
    problems.push('model.keyEnv must name an environment variable, e.g. "OPENROUTER_API_KEY"');
  }
  if (!(typeof model.provider === 'string' && /^[a-z0-9][a-z0-9-]*$/.test(model.provider))) problems.push('model.provider must be a provider name, e.g. "openrouter"');
  if (!(typeof model.default === 'string' && model.default.trim())) problems.push('model.default must name a model');
  const maxTokens = model.maxTokens === undefined ? 1_024 : model.maxTokens;
  if (!Number.isSafeInteger(maxTokens) || (maxTokens as number) < 16) problems.push('model.maxTokens must be a whole number of at least 16');

  // The ceiling: required, and nothing about it is assumed.
  let ceiling: Ceiling | null = null;
  if (!isObject(raw.ceiling)) {
    problems.push('ceiling is required: { "usdPerPost", "prices" } or { "models": [...] }. It is what a brain seat may cost you');
  } else if ('models' in raw.ceiling) {
    unknownFields(raw.ceiling, ['models'], 'ceiling', problems);
    const models = raw.ceiling.models;
    if (Array.isArray(models) && models.length > 0 && models.every((m) => typeof m === 'string' && m.trim())) ceiling = { models: models as string[] };
    else problems.push('ceiling.models must be a list of model ids');
  } else {
    unknownFields(raw.ceiling, ['usdPerPost', 'prices'], 'ceiling', problems);
    const usd = raw.ceiling.usdPerPost;
    const prices = raw.ceiling.prices;
    if (!(typeof usd === 'number' && Number.isFinite(usd) && usd >= 0)) problems.push('ceiling.usdPerPost must be a number of dollars, 0 or more');
    if (!(typeof prices === 'string' && prices in MODEL_LISTS)) problems.push(`ceiling.prices must be one of: ${Object.keys(MODEL_LISTS).join(', ')}`);
    if (typeof usd === 'number' && typeof prices === 'string' && prices in MODEL_LISTS) ceiling = { usdPerPost: usd, prices: prices as PricedProvider };
  }
  if (ceiling && 'prices' in ceiling && model.provider !== ceiling.prices) {
    problems.push(`ceiling.prices is ${ceiling.prices}'s list, but model.provider is ${String(model.provider)}: a brain is priced on the provider that runs it`);
  }

  // Posts.
  const posts = raw.posts === undefined ? {} : isObject(raw.posts) ? raw.posts : null;
  if (!posts) problems.push('posts must be an object');
  unknownFields(posts ?? {}, ['everyHours', 'maxChars', 'rules'], 'posts', problems);
  const everyHours = posts?.everyHours ?? 6;
  if (!(typeof everyHours === 'number' && everyHours > 0)) problems.push('posts.everyHours must be a number of hours above 0');
  const maxChars = posts?.maxChars ?? 280;
  if (!Number.isSafeInteger(maxChars) || (maxChars as number) < 1 || (maxChars as number) > 4_096) problems.push('posts.maxChars must be a whole number from 1 to 4096');
  const rules = posts?.rules === undefined ? null : typeof posts.rules === 'string' && posts.rules.trim() ? posts.rules : null;
  if (posts?.rules !== undefined && !rules) problems.push('posts.rules must be words');

  // Channels.
  const channels: ChannelConfig[] = [];
  const rawChannels = raw.channels === undefined ? [{ kind: 'stdout' }] : raw.channels;
  if (!Array.isArray(rawChannels) || rawChannels.length === 0) problems.push('channels must be a list with at least one channel');
  else {
    rawChannels.forEach((c, i) => {
      const where = `channels[${i}]`;
      if (!isObject(c)) return problems.push(`${where} must be an object`);
      if (c.kind === 'stdout') {
        unknownFields(c, ['kind'], where, problems);
        channels.push({ kind: 'stdout' });
      } else if (c.kind === 'webhook') {
        unknownFields(c, ['kind', 'url', 'secretEnv'], where, problems);
        if (!(typeof c.url === 'string' && /^https?:\/\//.test(c.url))) problems.push(`${where}.url must be an http(s) address`);
        if (c.secretEnv !== undefined && !(typeof c.secretEnv === 'string' && ENV_NAME.test(c.secretEnv))) problems.push(`${where}.secretEnv must name an environment variable`);
        channels.push({ kind: 'webhook', url: c.url as string, secretEnv: (c.secretEnv as string | undefined) ?? null });
      } else if (c.kind === 'telegram') {
        unknownFields(c, ['kind', 'tokenEnv', 'chat'], where, problems);
        if (!(typeof c.tokenEnv === 'string' && ENV_NAME.test(c.tokenEnv))) problems.push(`${where}.tokenEnv must name an environment variable`);
        if (!(typeof c.chat === 'string' && /^(@[A-Za-z0-9_]{5,32}|-?\d{1,20})$/.test(c.chat))) problems.push(`${where}.chat must be @channelname or a chat id`);
        channels.push({ kind: 'telegram', tokenEnv: c.tokenEnv as string, chat: c.chat as string });
      } else if (c.kind === 'x') {
        unknownFields(c, ['kind', ...X_KEY_FIELDS], where, problems);
        for (const field of X_KEY_FIELDS) {
          if (!(typeof c[field] === 'string' && ENV_NAME.test(c[field] as string))) problems.push(`${where}.${field} must name an environment variable`);
        }
        channels.push({
          kind: 'x',
          apiKeyEnv: c.apiKeyEnv as string,
          apiSecretEnv: c.apiSecretEnv as string,
          accessTokenEnv: c.accessTokenEnv as string,
          accessSecretEnv: c.accessSecretEnv as string,
        });
      } else problems.push(`${where}.kind must be stdout, webhook, telegram or x`);
    });
  }
  if (channels.some((c) => c.kind === 'x') && typeof maxChars === 'number' && maxChars > X_MAX) {
    problems.push(`posts.maxChars is ${maxChars}, and a post on X is at most ${X_MAX}`);
  }

  const state = raw.state === undefined ? './websitekit-run' : typeof raw.state === 'string' && raw.state.trim() ? raw.state : null;
  if (!state) problems.push('state must be a directory');
  const seed = raw.seed === undefined ? null : typeof raw.seed === 'string' && /^https?:\/\//.test(raw.seed) ? raw.seed : null;
  if (raw.seed !== undefined && !seed) problems.push('seed must be an http(s) address');

  if (problems.length || !ceiling || !state) return { ok: false, problems };
  return {
    ok: true,
    config: {
      bot: { chain: chain as number, token, site, collection },
      rpc,
      rpcEnv,
      ipfs,
      model: {
        endpoint: model.endpoint as string,
        keyEnv: (model.keyEnv as string | undefined) ?? null,
        provider: model.provider as string,
        default: (model.default as string).trim(),
        maxTokens: maxTokens as number,
      },
      ceiling,
      posts: { everyHours: everyHours as number, maxChars: maxChars as number, rules },
      channels,
      state,
      seed,
    },
  };
}

/**
 * Each `WEBSITEKIT_` variable and the setting it is. A secret's variable is named in the config
 * (`keyEnv`, `rpcEnv`, `tokenEnv`, `secretEnv`) as a file names its own, so it is read and hidden the
 * same way; every other value is put into the config as it is.
 */
export const ENV_SETTINGS = {
  WEBSITEKIT_CHAIN_ID: 'bot.chain',
  WEBSITEKIT_BOT: 'bot.token or bot.site: a token number, or the lines’ address',
  WEBSITEKIT_COLLECTION: 'bot.collection',
  WEBSITEKIT_RPC: 'rpcEnv: the chain’s endpoint, kept secret',
  WEBSITEKIT_IPFS: 'ipfs, comma-separated',
  WEBSITEKIT_MODEL_ENDPOINT: 'model.endpoint',
  WEBSITEKIT_MODEL_KEY: 'model.keyEnv: the model’s key; unset only for an endpoint that needs none',
  WEBSITEKIT_MODEL_PROVIDER: 'model.provider',
  WEBSITEKIT_MODEL: 'model.default',
  WEBSITEKIT_MAX_TOKENS: 'model.maxTokens',
  WEBSITEKIT_CEILING_USD: 'ceiling.usdPerPost, priced from model.provider’s list',
  WEBSITEKIT_CEILING_MODELS: 'ceiling.models, comma-separated',
  WEBSITEKIT_EVERY_HOURS: 'posts.everyHours',
  WEBSITEKIT_MAX_CHARS: 'posts.maxChars',
  WEBSITEKIT_RULES: 'posts.rules',
  WEBSITEKIT_TELEGRAM_TOKEN: 'a telegram channel’s tokenEnv',
  WEBSITEKIT_TELEGRAM_CHAT: 'a telegram channel’s chat',
  WEBSITEKIT_WEBHOOK_URL: 'a webhook channel’s url',
  WEBSITEKIT_WEBHOOK_SECRET: 'a webhook channel’s secretEnv',
  WEBSITEKIT_X_API_KEY: 'an x channel’s apiKeyEnv: the app’s API key',
  WEBSITEKIT_X_API_SECRET: 'an x channel’s apiSecretEnv: the app’s API key secret',
  WEBSITEKIT_X_ACCESS_TOKEN: 'an x channel’s accessTokenEnv: the account’s access token',
  WEBSITEKIT_X_ACCESS_SECRET: 'an x channel’s accessSecretEnv: the account’s access token secret',
  WEBSITEKIT_STATE: 'state',
  WEBSITEKIT_SEED: 'seed',
} as const;

/** An X channel's four variables, in `X_KEY_FIELDS`' order. */
const X_VARIABLES = ['WEBSITEKIT_X_API_KEY', 'WEBSITEKIT_X_API_SECRET', 'WEBSITEKIT_X_ACCESS_TOKEN', 'WEBSITEKIT_X_ACCESS_SECRET'] as const;

/** The variable that says the config is in the environment: a runner with it set reads no file. */
export const ENV_SWITCH = 'WEBSITEKIT_BOT';

/** The config's path for each variable, so a problem names what the person set. */
const VARIABLE_OF: Array<[RegExp, string]> = [
  [/^bot\.chain\b/, 'WEBSITEKIT_CHAIN_ID'],
  [/^bot\.(token|site)\b/, 'WEBSITEKIT_BOT'],
  [/^bot\.collection\b/, 'WEBSITEKIT_COLLECTION'],
  [/^ipfs\b/, 'WEBSITEKIT_IPFS'],
  [/^model\.endpoint\b/, 'WEBSITEKIT_MODEL_ENDPOINT'],
  [/^model\.provider\b/, 'WEBSITEKIT_MODEL_PROVIDER'],
  [/^model\.default\b/, 'WEBSITEKIT_MODEL'],
  [/^model\.maxTokens\b/, 'WEBSITEKIT_MAX_TOKENS'],
  [/^ceiling\.usdPerPost\b/, 'WEBSITEKIT_CEILING_USD'],
  [/^ceiling\.prices\b/, 'WEBSITEKIT_MODEL_PROVIDER'],
  [/^ceiling\.models\b/, 'WEBSITEKIT_CEILING_MODELS'],
  [/^posts\.everyHours\b/, 'WEBSITEKIT_EVERY_HOURS'],
  [/^posts\.maxChars\b/, 'WEBSITEKIT_MAX_CHARS'],
  [/^posts\.rules\b/, 'WEBSITEKIT_RULES'],
  [/^state\b/, 'WEBSITEKIT_STATE'],
  [/^seed\b/, 'WEBSITEKIT_SEED'],
  [/^channels\[\d+\]\.chat\b/, 'WEBSITEKIT_TELEGRAM_CHAT'],
  [/^channels\[\d+\]\.url\b/, 'WEBSITEKIT_WEBHOOK_URL'],
];

/** Other websitekit tools' variables (the SDK's scripts, the example site): not settings, not typos. */
const NOT_RUNNER_SETTINGS = new Set(['WEBSITEKIT_FACTORY', 'WEBSITEKIT_DEMO_SITE']);

/**
 * The config from `WEBSITEKIT_` variables, parsed by `parseConfig`. Required as a file's are: the
 * chain, the bot, the model's endpoint, provider and default, and a ceiling (`WEBSITEKIT_CEILING_USD`
 * or `WEBSITEKIT_CEILING_MODELS`), which has no default here either. Posts always go to standard
 * output too, which a host keeps as its log. An empty variable counts as unset.
 */
export function configFromEnv(env: Record<string, string | undefined>): Parsed {
  const value = (name: keyof typeof ENV_SETTINGS) => {
    const v = env[name]?.trim();
    return v ? v : undefined;
  };
  const number = (name: keyof typeof ENV_SETTINGS) => {
    const v = value(name);
    return v === undefined ? undefined : /^-?(\d+\.?\d*|\.\d+)$/.test(v) ? Number(v) : v;
  };
  const list = (name: keyof typeof ENV_SETTINGS) =>
    value(name)
      ?.split(',')
      .map((part) => part.trim())
      .filter(Boolean);
  const problems: string[] = [];
  for (const name of Object.keys(env)) {
    if (name.startsWith('WEBSITEKIT_') && !(name in ENV_SETTINGS) && !NOT_RUNNER_SETTINGS.has(name)) problems.push(`${name} is not a setting`);
  }

  const required: Array<keyof typeof ENV_SETTINGS> = ['WEBSITEKIT_CHAIN_ID', 'WEBSITEKIT_BOT', 'WEBSITEKIT_MODEL_ENDPOINT', 'WEBSITEKIT_MODEL_PROVIDER', 'WEBSITEKIT_MODEL'];
  for (const name of required) if (!value(name)) problems.push(`${name} is required: ${ENV_SETTINGS[name]}`);
  const usd = number('WEBSITEKIT_CEILING_USD');
  const models = list('WEBSITEKIT_CEILING_MODELS');
  if (usd === undefined && models === undefined) {
    problems.push('WEBSITEKIT_CEILING_USD (or WEBSITEKIT_CEILING_MODELS) is required: it is what a brain seat may cost you');
  }
  if (usd !== undefined && models !== undefined) problems.push('give WEBSITEKIT_CEILING_USD or WEBSITEKIT_CEILING_MODELS, not both');
  const telegram = [value('WEBSITEKIT_TELEGRAM_TOKEN'), value('WEBSITEKIT_TELEGRAM_CHAT')];
  if (telegram.filter(Boolean).length === 1) problems.push('WEBSITEKIT_TELEGRAM_TOKEN and WEBSITEKIT_TELEGRAM_CHAT go together');
  if (value('WEBSITEKIT_WEBHOOK_SECRET') && !value('WEBSITEKIT_WEBHOOK_URL')) problems.push('WEBSITEKIT_WEBHOOK_SECRET needs WEBSITEKIT_WEBHOOK_URL');
  const xSet = X_VARIABLES.filter((name) => value(name));
  if (xSet.length > 0 && xSet.length < X_VARIABLES.length) problems.push(`${X_VARIABLES.join(', ')} go together: all four, or none`);
  if (problems.length) return { ok: false, problems };

  const bot = value('WEBSITEKIT_BOT')!;
  const channels: unknown[] = [{ kind: 'stdout' }];
  if (telegram[0]) channels.push({ kind: 'telegram', tokenEnv: 'WEBSITEKIT_TELEGRAM_TOKEN', chat: telegram[1] });
  if (value('WEBSITEKIT_WEBHOOK_URL')) {
    channels.push({ kind: 'webhook', url: value('WEBSITEKIT_WEBHOOK_URL'), ...(value('WEBSITEKIT_WEBHOOK_SECRET') ? { secretEnv: 'WEBSITEKIT_WEBHOOK_SECRET' } : {}) });
  }
  if (xSet.length === X_VARIABLES.length) {
    const [apiKeyEnv, apiSecretEnv, accessTokenEnv, accessSecretEnv] = X_VARIABLES;
    channels.push({ kind: 'x', apiKeyEnv, apiSecretEnv, accessTokenEnv, accessSecretEnv });
  }
  const raw = {
    bot: {
      chain: number('WEBSITEKIT_CHAIN_ID'),
      ...(/^\d+$/.test(bot) ? { token: bot } : { site: bot }),
      ...(value('WEBSITEKIT_COLLECTION') ? { collection: value('WEBSITEKIT_COLLECTION') } : {}),
    },
    ...(value('WEBSITEKIT_RPC') ? { rpcEnv: 'WEBSITEKIT_RPC' } : {}),
    ...(list('WEBSITEKIT_IPFS') ? { ipfs: list('WEBSITEKIT_IPFS') } : {}),
    model: {
      endpoint: value('WEBSITEKIT_MODEL_ENDPOINT'),
      ...(value('WEBSITEKIT_MODEL_KEY') ? { keyEnv: 'WEBSITEKIT_MODEL_KEY' } : {}),
      provider: value('WEBSITEKIT_MODEL_PROVIDER'),
      default: value('WEBSITEKIT_MODEL'),
      ...(value('WEBSITEKIT_MAX_TOKENS') ? { maxTokens: number('WEBSITEKIT_MAX_TOKENS') } : {}),
    },
    ceiling: models ? { models } : { usdPerPost: usd, prices: value('WEBSITEKIT_MODEL_PROVIDER') },
    posts: {
      ...(value('WEBSITEKIT_EVERY_HOURS') ? { everyHours: number('WEBSITEKIT_EVERY_HOURS') } : {}),
      ...(value('WEBSITEKIT_MAX_CHARS') ? { maxChars: number('WEBSITEKIT_MAX_CHARS') } : {}),
      ...(value('WEBSITEKIT_RULES') ? { rules: value('WEBSITEKIT_RULES') } : {}),
    },
    channels,
    ...(value('WEBSITEKIT_STATE') ? { state: value('WEBSITEKIT_STATE') } : {}),
    ...(value('WEBSITEKIT_SEED') ? { seed: value('WEBSITEKIT_SEED') } : {}),
  };
  const parsed = parseConfig(raw);
  if (parsed.ok) return parsed;
  return {
    ok: false,
    problems: parsed.problems.map((problem) => {
      const found = VARIABLE_OF.find(([path]) => path.test(problem));
      return found ? `${found[1]}: ${problem}` : problem;
    }),
  };
}

/** The chain endpoint: the named variable's, the file's, or null for the chain's public one. */
export function rpcOf(config: Pick<RunnerConfig, 'rpc' | 'rpcEnv'>, env: Record<string, string | undefined>): string | null {
  return config.rpcEnv ? secretFrom(env, config.rpcEnv) : config.rpc;
}

/** Every secret the config names, as the environment holds them: what must never be printed. */
export function secretsOf(config: RunnerConfig, env: Record<string, string | undefined>): string[] {
  const names = [
    config.model.keyEnv,
    config.rpcEnv,
    ...config.channels.flatMap((c) =>
      c.kind === 'telegram' ? [c.tokenEnv] : c.kind === 'webhook' ? [c.secretEnv] : c.kind === 'x' ? X_KEY_FIELDS.map((field) => c[field]) : [],
    ),
  ];
  return names.flatMap((n) => (n && env[n]?.trim() ? [env[n]!.trim()] : []));
}

/** `text` with every secret in it replaced, for anything printed. */
export function redact(text: string, secrets: readonly string[]): string {
  return secrets.reduce((out, secret) => (secret ? out.split(secret).join('<secret>') : out), text);
}

/** A named secret from the environment, or a refusal that names the variable and never a value. */
export function secretFrom(env: Record<string, string | undefined>, name: string): string {
  const value = env[name]?.trim();
  if (!value) throw new Error(`${name} is not set`);
  return value;
}
