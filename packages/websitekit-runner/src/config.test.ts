import { describe, expect, it } from 'vitest';

import { parseConfig, redact, secretFrom, secretsOf } from './config';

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
    expect(problems({ ...BASE, channels: [{ kind: 'carrier-pigeon' }] }).join()).toMatch(/stdout, webhook or telegram/);
    expect(problems({ ...BASE, channels: [{ kind: 'telegram', token: '123:abc', chat: '@x_channel' }] }).join()).toMatch(/channels\[0\].token is not a setting/);
  });
});

describe('secretFrom', () => {
  it('reads a named variable, and names only the variable when it is missing', () => {
    expect(secretFrom({ A: ' value ' }, 'A')).toBe('value');
    expect(() => secretFrom({}, 'OPENROUTER_API_KEY')).toThrow('OPENROUTER_API_KEY is not set');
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
