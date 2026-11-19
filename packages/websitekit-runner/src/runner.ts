import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { MODEL_LISTS, PRICE_PARSERS, type ModelPrices, type PricedProvider } from '@websitekit/sdk/agents';

import { channelsOf } from './channels';
import { parseConfig, rpcOf, secretFrom, type RunnerConfig } from './config';
import { chat } from './model';
import type { PassDeps } from './run';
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
  /** The state directory, resolved against the config file. */
  stateDir: string;
  deps: PassDeps;
}

/**
 * Everything a pass needs, from a config file and the environment: the file parsed strictly, every
 * named secret read now (a missing one stops here, before the chain is read), the bot opened.
 */
export async function loadRunner(configPath: string, env: Record<string, string | undefined>, fetchImpl: typeof fetch = fetch): Promise<Runner> {
  const raw = JSON.parse(await readFile(configPath, 'utf-8')) as unknown;
  const parsed = parseConfig(raw);
  if (!parsed.ok) throw new Error(`${configPath} is not a runner config:\n  - ${parsed.problems.join('\n  - ')}`);
  const config = parsed.config;
  const apiKey = config.model.keyEnv ? secretFrom(env, config.model.keyEnv) : null;
  const channels = channelsOf(config.channels, env, fetchImpl);
  const stateDir = path.resolve(path.dirname(configPath), config.state);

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
    },
  };
}
