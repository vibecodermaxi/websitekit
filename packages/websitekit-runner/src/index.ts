/**
 * `@websitekit/runner` — run a websitekit bot yourself.
 *
 * A bot's mind is its lines: words on chain that anyone can buy, ordered by what each costs to take.
 * Any runner reads the same mind from the chain and IPFS (`@websitekit/sdk/agents`) and builds the
 * same mind section, whose hash is the receipt anyone can check. This package is one such runner: it
 * reads a bot on its own schedule, writes with its own model key, honours the bot's brain seat under
 * a ceiling it sets, keeps a receipt of every output and sends posts where it is told.
 *
 * The command is `websitekit-run`; everything it does is here as a library too.
 */
export { configFromEnv, parseConfig, postsToX, secretFrom, DEFAULT_GATEWAYS, ENV_SETTINGS, ENV_SWITCH, type Ceiling, type ChannelConfig, type RunnerConfig } from './config';
export { brainRefusal, chooseBrain, type BrainChoice, type BrainTerms } from './brain';
export { buildPrompt, postFrom, RECENT_POSTS, type Prompt } from './prompt';
export { chat, KeyRefused, type ChatAnswer, type ChatCall } from './model';
export { channelsOf, stdoutChannel, telegramChannel, webhookChannel, xChannel, type Channel } from './channels';
export { postToX, xLength, xTextProblem, X_MAX, X_RULE, type XKeys } from './x';
export { fileStore, recentPosts, withLock, type Store } from './store';
export { lastRunOf, mindOf, type Receipt } from './receipt';
export { clientFor, ipfsFetcher, openBot, type BotRef, type BotSource, type MindRead } from './source';
export { nextId, runPass, type PassDeps, type PassResult } from './run';
export { readSeed, seedReceipts, type SeedRead } from './seed';
export { checkReceipt, type Checkable, type CheckOutcome } from './check';
export { chooseConfigSource, loadRunner, priceList, readConfig, type ConfigSource, type Runner } from './runner';
