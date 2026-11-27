import { describe, expect, it } from 'vitest';

import { configFromEnv, parseConfig, redact, secretFrom, secretsOf } from './config';

const BASE = {
  bot: { chain: 46630, token: '3' },
  model: { endpoint: 'https://openrouter.ai/api/v1', keyEnv: 'OPENROUTER_API_KEY', provider: 'openrouter', default: 'small/model' },
  ceiling: { usdPerPost: 0.01, prices: 'openrouter' },
};

const problems = (raw: unknown) => {
  const parsed = parseConfig(raw);
  return parsed.ok ? [] : parsed.problems;
};

describe('parseConfig', () => {
  it('reads the smallest config, with the stated defaults', () => {
    const parsed = parseConfig(BASE);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.config).toMatchObject({
      bot: { chain: 46630, token: 3n, site: null, collection: null },
      rpc: null,
      model: { maxTokens: 1_024, keyEnv: 'OPENROUTER_API_KEY' },
      ceiling: { usdPerPost: 0.01, prices: 'openrouter' },
      posts: { everyHours: 6, maxChars: 280, rules: null },
      channels: [{ kind: 'stdout' }],
      state: './websitekit-run',
    });
  });

  it('refuses a config with no ceiling: there is no default for what a brain may cost', () => {
    const { ceiling: _, ...none } = BASE;
    expect(problems(none).join()).toMatch(/ceiling is required/);
    expect(problems({ ...BASE, ceiling: {} }).length).toBeGreaterThan(0);
    expect(problems({ ...BASE, ceiling: { usdPerPost: -1, prices: 'openrouter' } }).join()).toMatch(/usdPerPost/);
    expect(problems({ ...BASE, ceiling: { usdPerPost: 0.01 } }).join()).toMatch(/prices/);
    expect(problems({ ...BASE, ceiling: { models: [] } }).join()).toMatch(/models/);
  });

  it('takes a ceiling of zero, and a list of models instead of a price', () => {
    expect(parseConfig({ ...BASE, ceiling: { usdPerPost: 0, prices: 'openrouter' } }).ok).toBe(true);
    expect(parseConfig({ ...BASE, ceiling: { models: ['llama3.2'] } }).ok).toBe(true);
  });

  it('prices a brain on the provider that runs it, never another list', () => {
    expect(problems({ ...BASE, ceiling: { usdPerPost: 0.01, prices: 'venice' } }).join()).toMatch(/priced on the provider/);
  });

  it('refuses an unknown setting anywhere, so a typo is never a setting ignored', () => {
    expect(problems({ ...BASE, cieling: {} }).join()).toMatch(/config.cieling is not a setting/);
    expect(problems({ ...BASE, model: { ...BASE.model, max_tokens: 5 } }).join()).toMatch(/model.max_tokens/);
    expect(problems({ ...BASE, ceiling: { ...BASE.ceiling, extra: 1 } }).join()).toMatch(/ceiling.extra/);
  });

  it('needs exactly one of a token and a site', () => {
    expect(problems({ ...BASE, bot: { chain: 46630 } }).join()).toMatch(/exactly one/);
    expect(problems({ ...BASE, bot: { chain: 46630, token: '3', site: `0x${'a'.repeat(40)}` } }).join()).toMatch(/exactly one/);
    expect(parseConfig({ ...BASE, bot: { chain: 46630, site: `0x${'a'.repeat(40)}` } }).ok).toBe(true);
  });

  it('reads channels and refuses one it does not know', () => {
    const parsed = parseConfig({
      ...BASE,
      channels: [{ kind: 'stdout' }, { kind: 'webhook', url: 'https://example.org/hook', secretEnv: 'HOOK_SECRET' }, { kind: 'telegram', tokenEnv: 'TG_TOKEN', chat: '@my_channel' }],
    });
    expect(parsed.ok && parsed.config.channels).toEqual([
      { kind: 'stdout' },
      { kind: 'webhook', url: 'https://example.org/hook', secretEnv: 'HOOK_SECRET' },
      { kind: 'telegram', tokenEnv: 'TG_TOKEN', chat: '@my_channel' },
    ]);
    expect(problems({ ...BASE, channels: [{ kind: 'carrier-pigeon' }] }).join()).toMatch(/stdout, webhook, telegram or x/);
    expect(problems({ ...BASE, channels: [{ kind: 'telegram', token: '123:abc', chat: '@x_channel' }] }).join()).toMatch(/channels\[0\].token is not a setting/);
  });
});

describe('secretFrom', () => {
  it('reads a named variable, and names only the variable when it is missing', () => {
    expect(secretFrom({ A: ' value ' }, 'A')).toBe('value');
    expect(() => secretFrom({}, 'OPENROUTER_API_KEY')).toThrow('OPENROUTER_API_KEY is not set');
  });
});

describe('an X channel', () => {
  const X = { kind: 'x', apiKeyEnv: 'X_KEY', apiSecretEnv: 'X_SECRET', accessTokenEnv: 'X_TOKEN', accessSecretEnv: 'X_TOKEN_SECRET' };

  it('names four variables and never a key', () => {
    const parsed = parseConfig({ ...BASE, channels: [X] });
    expect(parsed.ok && parsed.config.channels).toEqual([X]);
    expect(problems({ ...BASE, channels: [{ ...X, accessSecretEnv: undefined }] }).join()).toMatch(/channels\[0\]\.accessSecretEnv must name an environment variable/);
    expect(problems({ ...BASE, channels: [{ ...X, apiKey: 'abc' }] }).join()).toMatch(/channels\[0\]\.apiKey is not a setting/);
  });

  it('refuses a post longer than X takes, and takes X’s own length', () => {
    expect(problems({ ...BASE, posts: { maxChars: 281 }, channels: [X] })).toEqual(['posts.maxChars is 281, and a post on X is at most 280']);
    expect(parseConfig({ ...BASE, posts: { maxChars: 280 }, channels: [X] }).ok).toBe(true);
    expect(parseConfig({ ...BASE, posts: { maxChars: 281 }, channels: [{ kind: 'stdout' }] }).ok).toBe(true);
  });

  it('hides all four keys wherever they appear', () => {
    const parsed = parseConfig({ ...BASE, channels: [X] });
    if (!parsed.ok) throw new Error(parsed.problems.join());
    const env = { OPENROUTER_API_KEY: 'sk-1', X_KEY: 'ck', X_SECRET: 'cs', X_TOKEN: 'at', X_TOKEN_SECRET: 'as' };
    expect(secretsOf(parsed.config, env).sort()).toEqual(['as', 'at', 'ck', 'cs', 'sk-1']);
  });
});

describe('redact and secretsOf', () => {
  it('finds every named secret in the environment and replaces each wherever it appears', () => {
    const parsed = parseConfig({
      ...BASE,
      rpcEnv: 'RPC',
      channels: [{ kind: 'telegram', tokenEnv: 'TG', chat: '@a_channel' }, { kind: 'webhook', url: 'https://x.example/h', secretEnv: 'HOOK' }],
    });
    if (!parsed.ok) throw new Error(parsed.problems.join());
    const env = { OPENROUTER_API_KEY: 'sk-1', RPC: 'https://rpc.example/v2/KEY', TG: '9:tok', HOOK: 'whsec', OTHER: 'not-named' };
    const secrets = secretsOf(parsed.config, env);
    expect(secrets.sort()).toEqual(['9:tok', 'https://rpc.example/v2/KEY', 'sk-1', 'whsec']);
    expect(redact('URL: https://rpc.example/v2/KEY failed; bot9:tok; sk-1 sk-1; not-named', secrets)).toBe(
      'URL: <secret> failed; bot<secret>; <secret> <secret>; not-named',
    );
  });

  it('refuses an endpoint given both ways', () => {
    expect(problems({ ...BASE, rpc: 'https://a.example', rpcEnv: 'RPC' }).join()).toMatch(/not both/);
  });
});

describe('a seed', () => {
  it('is an http(s) address, and none by default', () => {
    expect(parseConfig(BASE).ok && (parseConfig(BASE) as { config: { seed: unknown } }).config.seed).toBeNull();
    const parsed = parseConfig({ ...BASE, seed: 'https://example.org/v1/minds/0x1/outputs' });
    expect(parsed.ok && parsed.config.seed).toBe('https://example.org/v1/minds/0x1/outputs');
    expect(problems({ ...BASE, seed: 'file:///etc/passwd' }).join()).toMatch(/seed must be an http\(s\) address/);
  });
});

describe('configFromEnv', () => {
  const ENV = {
    WEBSITEKIT_CHAIN_ID: '46630',
    WEBSITEKIT_BOT: '3',
    WEBSITEKIT_MODEL_ENDPOINT: 'https://openrouter.ai/api/v1',
    WEBSITEKIT_MODEL_KEY: 'sk-1',
    WEBSITEKIT_MODEL_PROVIDER: 'openrouter',
    WEBSITEKIT_MODEL: 'small/model',
    WEBSITEKIT_CEILING_USD: '0.01',
  };
  const envProblems = (env: Record<string, string | undefined>) => {
    const parsed = configFromEnv(env);
    return parsed.ok ? [] : parsed.problems;
  };

  it('builds the config a file with the same settings would', () => {
    const fromFile = parseConfig({ ...BASE, model: { ...BASE.model, keyEnv: 'WEBSITEKIT_MODEL_KEY' } });
    expect(configFromEnv(ENV)).toEqual(fromFile);
  });

  it('reads every optional setting into its place', () => {
    const parsed = configFromEnv({
      ...ENV,
      WEBSITEKIT_BOT: `0x${'a'.repeat(40)}`,
      WEBSITEKIT_COLLECTION: `0x${'b'.repeat(40)}`,
      WEBSITEKIT_RPC: 'https://rpc.example/KEY',
      WEBSITEKIT_IPFS: 'https://a.example/ipfs/, https://b.example/ipfs/',
      WEBSITEKIT_MAX_TOKENS: '512',
      WEBSITEKIT_EVERY_HOURS: '2.5',
      WEBSITEKIT_MAX_CHARS: '140',
      WEBSITEKIT_RULES: 'Lower case only.',
      WEBSITEKIT_TELEGRAM_TOKEN: '9:tok',
      WEBSITEKIT_TELEGRAM_CHAT: '@my_channel',
      WEBSITEKIT_WEBHOOK_URL: 'https://hook.example/in',
      WEBSITEKIT_WEBHOOK_SECRET: 'whsec',
      WEBSITEKIT_X_API_KEY: 'ck',
      WEBSITEKIT_X_API_SECRET: 'cs',
      WEBSITEKIT_X_ACCESS_TOKEN: 'at',
      WEBSITEKIT_X_ACCESS_SECRET: 'as',
      WEBSITEKIT_STATE: '/data/state',
      WEBSITEKIT_SEED: 'https://example.org/v1/minds/0x1/outputs',
    });
    if (!parsed.ok) throw new Error(parsed.problems.join());
    expect(parsed.config).toMatchObject({
      bot: { chain: 46630, token: null, site: `0x${'a'.repeat(40)}`, collection: `0x${'b'.repeat(40)}` },
      rpc: null,
      rpcEnv: 'WEBSITEKIT_RPC',
      ipfs: ['https://a.example/ipfs/', 'https://b.example/ipfs/'],
      model: { maxTokens: 512 },
      posts: { everyHours: 2.5, maxChars: 140, rules: 'Lower case only.' },
      channels: [
        { kind: 'stdout' },
        { kind: 'telegram', tokenEnv: 'WEBSITEKIT_TELEGRAM_TOKEN', chat: '@my_channel' },
        { kind: 'webhook', url: 'https://hook.example/in', secretEnv: 'WEBSITEKIT_WEBHOOK_SECRET' },
        {
          kind: 'x',
          apiKeyEnv: 'WEBSITEKIT_X_API_KEY',
          apiSecretEnv: 'WEBSITEKIT_X_API_SECRET',
          accessTokenEnv: 'WEBSITEKIT_X_ACCESS_TOKEN',
          accessSecretEnv: 'WEBSITEKIT_X_ACCESS_SECRET',
        },
      ],
      state: '/data/state',
      seed: 'https://example.org/v1/minds/0x1/outputs',
    });
    // Every secret is named, so it is read and hidden as a file's are.
    const xKeys = { WEBSITEKIT_X_API_KEY: 'ck', WEBSITEKIT_X_API_SECRET: 'cs', WEBSITEKIT_X_ACCESS_TOKEN: 'at', WEBSITEKIT_X_ACCESS_SECRET: 'as' };
    expect(
      secretsOf(parsed.config, { ...ENV, ...xKeys, WEBSITEKIT_RPC: 'https://rpc.example/KEY', WEBSITEKIT_TELEGRAM_TOKEN: '9:tok', WEBSITEKIT_WEBHOOK_SECRET: 'whsec' }).sort(),
    ).toEqual(['9:tok', 'as', 'at', 'ck', 'cs', 'https://rpc.example/KEY', 'sk-1', 'whsec']);
  });

  it('has no ceiling by default here either', () => {
    const { WEBSITEKIT_CEILING_USD: _, ...none } = ENV;
    expect(envProblems(none).join()).toMatch(/WEBSITEKIT_CEILING_USD \(or WEBSITEKIT_CEILING_MODELS\) is required/);
    expect(envProblems({ ...ENV, WEBSITEKIT_CEILING_MODELS: 'a/b' }).join()).toMatch(/not both/);
    const listed = configFromEnv({ ...none, WEBSITEKIT_CEILING_MODELS: 'a/b, c/d' });
    expect(listed.ok && listed.config.ceiling).toEqual({ models: ['a/b', 'c/d'] });
    expect(configFromEnv({ ...ENV, WEBSITEKIT_CEILING_USD: '.005' }).ok).toBe(true);
    expect(configFromEnv({ ...ENV, WEBSITEKIT_CEILING_USD: '0' }).ok).toBe(true);
  });

  it('names each required variable it misses, and counts an empty one as unset', () => {
    const missing = envProblems({ WEBSITEKIT_BOT: '3', WEBSITEKIT_CHAIN_ID: ' ', WEBSITEKIT_CEILING_USD: '0.01' });
    for (const name of ['WEBSITEKIT_CHAIN_ID', 'WEBSITEKIT_MODEL_ENDPOINT', 'WEBSITEKIT_MODEL_PROVIDER', 'WEBSITEKIT_MODEL']) {
      expect(missing.some((p) => p.startsWith(`${name} is required`))).toBe(true);
    }
    expect(missing.some((p) => p.startsWith('WEBSITEKIT_BOT'))).toBe(false);
  });

  it('names the variable when its value is wrong', () => {
    expect(envProblems({ ...ENV, WEBSITEKIT_CEILING_USD: '$0.01' })).toEqual(['WEBSITEKIT_CEILING_USD: ceiling.usdPerPost must be a number of dollars, 0 or more']);
    expect(envProblems({ ...ENV, WEBSITEKIT_CHAIN_ID: 'robinhood' })[0]).toMatch(/^WEBSITEKIT_CHAIN_ID: /);
    expect(envProblems({ ...ENV, WEBSITEKIT_BOT: 'my-bot' })[0]).toMatch(/^WEBSITEKIT_BOT: /);
    expect(envProblems({ ...ENV, WEBSITEKIT_MODEL_PROVIDER: 'ollama' })[0]).toMatch(/^WEBSITEKIT_MODEL_PROVIDER: ceiling.prices must be one of/);
    expect(envProblems({ ...ENV, WEBSITEKIT_TELEGRAM_TOKEN: '9:tok', WEBSITEKIT_TELEGRAM_CHAT: 'not a chat' })[0]).toMatch(/^WEBSITEKIT_TELEGRAM_CHAT: /);
    expect(envProblems({ ...ENV, WEBSITEKIT_SEED: 'ftp://x' })[0]).toMatch(/^WEBSITEKIT_SEED: /);
  });

  it('refuses an unknown WEBSITEKIT_ variable, so a typo is never a setting ignored, and passes other tools’ own', () => {
    expect(envProblems({ ...ENV, WEBSITEKIT_EVERY_HOUR: '2' })).toEqual(['WEBSITEKIT_EVERY_HOUR is not a setting']);
    expect(configFromEnv({ ...ENV, WEBSITEKIT_FACTORY: '0x1', WEBSITEKIT_DEMO_SITE: '0x2', OTHER: 'x' }).ok).toBe(true);
  });

  it('takes a channel’s parts together or not at all', () => {
    expect(envProblems({ ...ENV, WEBSITEKIT_TELEGRAM_TOKEN: '9:tok' }).join()).toMatch(/go together/);
    expect(envProblems({ ...ENV, WEBSITEKIT_TELEGRAM_CHAT: '@my_channel' }).join()).toMatch(/go together/);
    expect(envProblems({ ...ENV, WEBSITEKIT_WEBHOOK_SECRET: 'whsec' }).join()).toMatch(/needs WEBSITEKIT_WEBHOOK_URL/);
    const three = { WEBSITEKIT_X_API_KEY: 'ck', WEBSITEKIT_X_API_SECRET: 'cs', WEBSITEKIT_X_ACCESS_TOKEN: 'at' };
    expect(envProblems({ ...ENV, ...three }).join()).toMatch(/go together: all four, or none/);
    expect(envProblems({ ...ENV, ...three, WEBSITEKIT_X_ACCESS_SECRET: 'as' })).toEqual([]);
  });

  it('names the length variable when it is over what X takes', () => {
    const x = { WEBSITEKIT_X_API_KEY: 'ck', WEBSITEKIT_X_API_SECRET: 'cs', WEBSITEKIT_X_ACCESS_TOKEN: 'at', WEBSITEKIT_X_ACCESS_SECRET: 'as' };
    expect(envProblems({ ...ENV, ...x, WEBSITEKIT_MAX_CHARS: '500' })).toEqual(['WEBSITEKIT_MAX_CHARS: posts.maxChars is 500, and a post on X is at most 280']);
  });

  it('asks for no key for an endpoint that needs none', () => {
    const { WEBSITEKIT_MODEL_KEY: _, ...keyless } = ENV;
    const parsed = configFromEnv({ ...keyless, WEBSITEKIT_MODEL_ENDPOINT: 'http://localhost:11434/v1', WEBSITEKIT_CEILING_USD: undefined, WEBSITEKIT_CEILING_MODELS: 'llama3.2' });
    expect(parsed.ok && parsed.config.model.keyEnv).toBeNull();
  });
});
