#!/usr/bin/env node
/**
 * `websitekit-run` — run a websitekit bot yourself.
 *
 *   websitekit-run once  [--config websitekit-run.json]   one pass: post if one is due, then exit
 *   websitekit-run watch [--config …] [--every 15]       a pass now and every N minutes
 *   websitekit-run mind  [--config …]                    the bot's mind section now, and its hash
 *   websitekit-run check [--config …] [receipt …]        rebuild receipts' minds from the chain
 *
 * The config is `--config`'s file; else, when `WEBSITEKIT_BOT` is set, the `WEBSITEKIT_` variables
 * (`configFromEnv`, for a host where a file is awkward); else `./websitekit-run.json`. A file and
 * `WEBSITEKIT_BOT` together are refused: a runner never guesses which bot it runs.
 *
 * `check` takes receipt files (one JSON receipt, or JSON lines) or addresses of receipts, ours
 * included (`https://…/v1/minds/<bot>/outputs/<id>`); with none, this runner's own.
 *
 * Exit codes: 0 done (nothing due is done); 1 a pass failed, or a receipt did not match; 2 the
 * config or the command is wrong.
 */
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { checkReceipt, type Checkable } from './check';
import { redact, rpcOf, secretsOf } from './config';
import { KeyRefused } from './model';
import { runPass } from './run';
import { chooseConfigSource, loadRunner, readConfig, type ConfigSource } from './runner';
import { clientFor, ipfsFetcher, openBot, type BotSource } from './source';
import { fileStore, withLock } from './store';

const USAGE = `usage: websitekit-run <once|watch|mind|check> [--config websitekit-run.json] [--every minutes] [receipt …]`;

class UsageError extends Error {}

async function once(from: ConfigSource): Promise<number> {
  const runner = await loadRunner(from, process.env);
  const locked = await withLock(runner.stateDir, () => runPass(runner.config, runner.deps));
  if (!locked) {
    console.error('another pass holds the lock; skipped');
    return 0;
  }
  const result = locked.value;
  if (result.kind === 'not-due') {
    console.error('nothing due');
    return 0;
  }
  for (const d of result.deliveries) if (!d.ok) console.error(`${d.channel}: ${hide(d.error ?? '')}`);
  return 0;
}

async function watch(from: ConfigSource, everyMinutes: number): Promise<number> {
  for (;;) {
    try {
      await once(from);
    } catch (error) {
      console.error(`pass failed: ${message(error)}`);
      // A refused key does not fix itself; every other failure is tried again next time.
      if (error instanceof KeyRefused) return 1;
    }
    await new Promise((resolve) => setTimeout(resolve, everyMinutes * 60_000));
  }
}

async function mind(from: ConfigSource): Promise<number> {
  const runner = await loadRunner(from, process.env);
  const read = await runner.deps.source.read();
  process.stdout.write(`${read.section}\n\n`);
  console.error(`block ${read.mind.atBlock} · mind hash ${read.mindHash}`);
  return 0;
}

/** Receipts from files (one JSON receipt or JSON lines) and addresses. */
async function receiptsFrom(sources: string[]): Promise<Checkable[]> {
  const out: Checkable[] = [];
  for (const from of sources) {
    if (/^https?:\/\//.test(from)) {
      const response = await fetch(from, { signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(`${from} answered ${response.status}`);
      out.push((await response.json()) as Checkable);
      continue;
    }
    const text = (await readFile(from, 'utf-8')).trim();
    if (text.startsWith('{') && !text.includes('\n')) out.push(JSON.parse(text) as Checkable);
    else for (const line of text.split('\n')) if (line.trim()) out.push(JSON.parse(line) as Checkable);
  }
  return out;
}

async function check(from: ConfigSource, sources: string[]): Promise<number> {
  const { config, baseDir } = await readConfig(from, process.env);
  const receipts = sources.length ? await receiptsFrom(sources) : await fileStore(path.resolve(baseDir, config.state)).receipts();
  if (!receipts.length) {
    console.error('no receipts to check');
    return 0;
  }
  // Each bot is opened once, on the config's chain: a receipt names its bot, not its chain.
  const client = clientFor(config.bot.chain, rpcOf(config, process.env));
  const fetchCid = ipfsFetcher(config.ipfs);
  const opened = new Map<string, BotSource>();
  let failed = 0;
  for (const receipt of receipts) {
    const key = `${receipt.token.collection.toLowerCase()}:${receipt.token.id}`;
    let source = opened.get(key);
    if (!source) {
      source = await openBot({ chain: config.bot.chain, token: BigInt(receipt.token.id), site: null, collection: receipt.token.collection }, { client, fetchCid });
      opened.set(key, source);
    }
    const outcome = await checkReceipt(receipt, source);
    if (!outcome.ok) failed++;
    console.log(`${outcome.ok ? 'ok  ' : 'FAIL'} #${outcome.id ?? '?'} at block ${outcome.block}${outcome.problem ? `: ${outcome.problem}` : ''}`);
  }
  console.error(`${receipts.length - failed} of ${receipts.length} rebuilt to their hash`);
  return failed ? 1 : 0;
}

/**
 * Values never to print. A keyed RPC address rides in the chain library's own error text, and a
 * Telegram token in every Bot API address: every message goes through `hide`.
 */
const SECRETS: string[] = [];

function hide(text: string): string {
  return redact(text, SECRETS);
}

function message(error: unknown): string {
  return hide((error instanceof Error ? error.message : String(error)).split('\n').slice(0, 8).join('\n'));
}

/** The config's secrets, read before any command runs so nothing it prints can carry one. */
async function learnSecrets(from: ConfigSource): Promise<void> {
  const read = await readConfig(from, process.env).catch(() => null);
  if (read) SECRETS.push(...secretsOf(read.config, process.env));
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { config: { type: 'string', short: 'c' }, every: { type: 'string' }, help: { type: 'boolean', short: 'h' } },
  });
  const [command, ...rest] = positionals;
  if (values.help || !command) {
    console.log(USAGE);
    return values.help ? 0 : 2;
  }
  if (!['once', 'watch', 'mind', 'check'].includes(command)) throw new UsageError(USAGE);
  let from: ConfigSource;
  try {
    from = chooseConfigSource(values.config, process.env, existsSync);
  } catch (error) {
    throw new UsageError(message(error));
  }
  await learnSecrets(from);
  if (command === 'once') return once(from);
  if (command === 'watch') {
    const every = values.every === undefined ? 15 : Number(values.every);
    if (!Number.isFinite(every) || every < 1) throw new UsageError('--every is a number of minutes, 1 or more');
    return watch(from, every);
  }
  if (command === 'mind') return mind(from);
  if (command === 'check') return check(from, rest);
  throw new UsageError(USAGE);
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (error) => {
    console.error(message(error));
    const configWrong = error instanceof UsageError || /(is|are) not a runner config|is not set|ENOENT/.test(String(error?.message ?? error));
    process.exit(configWrong ? 2 : 1);
  },
);
