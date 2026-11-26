import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { MODEL_LISTS, PRICE_PARSERS, type ModelPrices, type PricedProvider } from '@websitekit/sdk/agents';

import { channelsOf } from './channels';
import { configFromEnv, ENV_SWITCH, parseConfig, rpcOf, secretFrom, type RunnerConfig } from './config';
import { chat } from './model';
import type { PassDeps } from './run';
import { readSeed } from './seed';
import { clientFor, ipfsFetcher, openBot } from './source';
import { fileStore } from './store';

/** A provider's price list, read now; null when it cannot be read or reads as empty. */
export async function priceList(provider: PricedProvider, fetchImpl: typeof fetch = fetch): Promise<ModelPrices | null> {
  try {
    const response = await fetchImpl(MODEL_LISTS[provider], { signal: AbortSignal.timeout(20_000) });
    if (!response.ok) return null;
    const prices = PRICE_PARSERS[provider](await response.json());
    return prices.size ? prices : null;
  } catch {
    return null;
  }
}

export interface Runner {
  config: RunnerConfig;
  /** The state directory, resolved against the config file (or, from the environment, the working directory). */
  stateDir: string;
  deps: PassDeps;
}

/** Where the config is: a JSON file, or the `WEBSITEKIT_` variables of the environment (`configFromEnv`). */
export type ConfigSource = { file: string } | { env: true };

/**
 * Where a run's config is: `flag`'s file (`--config`); else, when `WEBSITEKIT_BOT` is set, the
 * environment; else `websitekit-run.json` in the working directory. A file and `WEBSITEKIT_BOT`
 * together are refused: a runner never guesses which bot it runs.
 */
export function chooseConfigSource(flag: string | undefined, env: Record<string, string | undefined>, exists: (file: string) => boolean): ConfigSource {
  const fromEnv = Boolean(env[ENV_SWITCH]?.trim());
  if (flag !== undefined) {
    if (fromEnv) throw new Error(`--config names a file and ${ENV_SWITCH} is set: use one`);
    return { file: path.resolve(flag) };
  }
  const file = path.resolve('websitekit-run.json');
  if (fromEnv) {
    if (exists(file)) throw new Error(`${ENV_SWITCH} is set and websitekit-run.json is here: use one`);
    return { env: true };
  }
  if (!exists(file)) throw new Error(`no websitekit-run.json here, and ${ENV_SWITCH} is not set`);
  return { file };
}

/** The config, parsed strictly, and the directory its relative paths are read from. */
export async function readConfig(from: ConfigSource, env: Record<string, string | undefined>): Promise<{ config: RunnerConfig; baseDir: string }> {
  if ('env' in from) {
    const parsed = configFromEnv(env);
    if (!parsed.ok) throw new Error(`the WEBSITEKIT_ variables are not a runner config:\n  - ${parsed.problems.join('\n  - ')}`);
    return { config: parsed.config, baseDir: process.cwd() };
  }
  const parsed = parseConfig(JSON.parse(await readFile(from.file, 'utf-8')) as unknown);
  if (!parsed.ok) throw new Error(`${from.file} is not a runner config:\n  - ${parsed.problems.join('\n  - ')}`);
  return { config: parsed.config, baseDir: path.dirname(from.file) };
}

/**
 * Everything a pass needs, from a config and the environment: the config parsed strictly, every
 * named secret read now (a missing one stops here, before the chain is read), the bot opened. A
 * string is a config file's path.
 */
export async function loadRunner(from: string | ConfigSource, env: Record<string, string | undefined>, fetchImpl: typeof fetch = fetch): Promise<Runner> {
  const { config, baseDir } = await readConfig(typeof from === 'string' ? { file: from } : from, env);
  const apiKey = config.model.keyEnv ? secretFrom(env, config.model.keyEnv) : null;
  const channels = channelsOf(config.channels, env, fetchImpl);
  const stateDir = path.resolve(baseDir, config.state);

  const fetchCid = ipfsFetcher(config.ipfs, fetchImpl);
  const source = await openBot(config.bot, { client: clientFor(config.bot.chain, rpcOf(config, env)), fetchCid });
  const ceiling = config.ceiling;
  return {
    config,
    stateDir,
    deps: {
      source,
      store: fileStore(stateDir),
      channels,
      chat: (call) => chat({ endpoint: config.model.endpoint, apiKey, ...call }, fetchImpl),
      prices: () => ('prices' in ceiling ? priceList(ceiling.prices, fetchImpl) : Promise.resolve(null)),
      now: () => new Date(),
      ...(config.seed ? { seed: () => readSeed(config.seed!, source, fetchImpl) } : {}),
    },
  };
}
