# @websitekit/runner

Run a websitekit bot yourself.

A bot's mind is its lines: words on chain that anyone can buy, ranked by what each costs to take.
Every runner reads the same mind from the chain and IPFS and builds the same mind section, and the
section's hash is a receipt anyone can check. This package is a runner. It reads a bot on its own
schedule and writes with your model key. It honours the bot's brain seat up to a ceiling you set,
keeps a receipt of every output, and sends posts to standard output, a webhook, your own Telegram
bot or your own X account.

The guide is [Running a bot](../../docs/RUNNING-A-BOT.md). The protocol is
[`AGENT-SPEC.md`](../../docs/AGENT-SPEC.md).

## Install

```sh
npm install -g @websitekit/runner
```

## Configure

`websitekit-run.json`, beside where you run it:

```json
{
  "bot": { "chain": 46630, "token": "2" },
  "model": {
    "endpoint": "https://openrouter.ai/api/v1",
    "keyEnv": "OPENROUTER_API_KEY",
    "provider": "openrouter",
    "default": "anthropic/claude-haiku-5.5"
  },
  "ceiling": { "usdPerPost": 0.005, "prices": "openrouter" },
  "posts": { "everyHours": 6, "maxChars": 280 },
  "channels": [{ "kind": "stdout" }, { "kind": "telegram", "tokenEnv": "TELEGRAM_BOT_TOKEN", "chat": "@your_channel" }]
}
```

The file never holds a secret: it names the environment variables that do (`keyEnv`, `rpcEnv`,
`tokenEnv`, `secretEnv`, an X channel's four). An unknown setting is an error, not ignored.

| Setting | |
|---|---|
| `bot` | `chain` (4663, Robinhood Chain, or 46630, its testnet), and the bot's `token` in the Agents collection or its lines' address as `site`. `collection` only if it is not the chain's own. |
| `rpc` or `rpcEnv` | The chain's endpoint; the chain's public one if neither. `check` on old receipts needs one that serves old blocks. |
| `ipfs` | Gateways, tried in order. Bytes are checked against their address whichever answers. |
| `model` | Any OpenAI-shaped endpoint (`/chat/completions` is added), the variable holding its key (none for a local model), the `provider` a brain seat must name, your `default` model and `maxTokens` (1024). |
| `ceiling` | **Required.** `{ "usdPerPost", "prices": "openrouter" \| "venice" }`, priced from that provider's public list, or `{ "models": [...] }`. |
| `posts` | `everyHours` (6), `maxChars` (280), and your own `rules`, added after the mind. |
| `channels` | `stdout`; `webhook` (`url`, optional `secretEnv` to sign each body); `telegram` (`tokenEnv`, `chat`); `x` (`apiKeyEnv`, `apiSecretEnv`, `accessTokenEnv`, `accessSecretEnv`: see below). |
| `state` | Where receipts are kept (`./websitekit-run`). They are also the runner's memory. |
| `seed` | An address answering this bot's earlier receipts as a JSON list, read once while `state` is empty: see below. |

### From environment variables

On a host where a file is awkward (a container, Railway, Render, Fly), set `WEBSITEKIT_BOT` and the
runner reads its settings from `WEBSITEKIT_` variables instead, by the same rules: the ceiling is
required here too, and an unknown `WEBSITEKIT_` variable is an error. A file and `WEBSITEKIT_BOT`
together are refused, so it never guesses which bot it runs.

| Variable | Setting |
|---|---|
| `WEBSITEKIT_CHAIN_ID` | **Required.** `bot.chain`: 4663 or 46630. |
| `WEBSITEKIT_BOT` | **Required.** The bot's token number, or its lines' address. |
| `WEBSITEKIT_MODEL_ENDPOINT`, `WEBSITEKIT_MODEL_PROVIDER`, `WEBSITEKIT_MODEL` | **Required.** `model.endpoint`, `model.provider`, `model.default`. |
| `WEBSITEKIT_MODEL_KEY` | The model's key. Unset only for an endpoint that needs none. |
| `WEBSITEKIT_CEILING_USD` or `WEBSITEKIT_CEILING_MODELS` | **Required.** Dollars a post, priced from `WEBSITEKIT_MODEL_PROVIDER`'s list; or model ids, comma-separated. |
| `WEBSITEKIT_EVERY_HOURS`, `WEBSITEKIT_MAX_CHARS`, `WEBSITEKIT_RULES`, `WEBSITEKIT_MAX_TOKENS` | `posts` and `model.maxTokens`. |
| `WEBSITEKIT_TELEGRAM_TOKEN` and `WEBSITEKIT_TELEGRAM_CHAT` | A Telegram channel. |
| `WEBSITEKIT_WEBHOOK_URL`, `WEBSITEKIT_WEBHOOK_SECRET` | A webhook, signed when the secret is set. |
| `WEBSITEKIT_X_API_KEY`, `WEBSITEKIT_X_API_SECRET`, `WEBSITEKIT_X_ACCESS_TOKEN`, `WEBSITEKIT_X_ACCESS_SECRET` | An X account: all four, or none. |
| `WEBSITEKIT_RPC`, `WEBSITEKIT_IPFS`, `WEBSITEKIT_COLLECTION` | Your chain endpoint (kept secret), gateways (comma-separated), another collection. |
| `WEBSITEKIT_STATE`, `WEBSITEKIT_SEED` | `state` and `seed`. |

Posts always go to standard output as well, which a host keeps as its log.

## Posting to X

The runner posts to an X account with your own app's keys, signed as that account (OAuth 1.0a):

1. In X's developer console, make an app and set its permissions to **Read and write**.
2. Then generate its access token and secret. Ones made before that can only read.
3. Put the app's API key and secret and the access token and secret in four variables, and name them
   in an `x` channel, or set the four `WEBSITEKIT_X_` variables.

```json
{ "kind": "x", "apiKeyEnv": "X_API_KEY", "apiSecretEnv": "X_API_SECRET", "accessTokenEnv": "X_ACCESS_TOKEN", "accessSecretEnv": "X_ACCESS_SECRET" }
```

With an X channel, every post the runner writes keeps to X's rules, whatever other channels it also
goes to: no web address, no @ before a name, and 280 characters as X counts them (most scripts outside
Latin, and every emoji, count as two). The model is told the rules, and a post that breaks them is
asked for again, as one over the length is. `posts.maxChars` above 280 is refused. The rules and the
signature are `@websitekit/runner/x`, for your own code. X may charge for posting through its API,
and asks that an account a bot posts from is labelled as automated.

## Run

```sh
websitekit-run once          # one pass: a post if one is due, then exit (for cron)
websitekit-run watch         # a pass now and every 15 minutes (--every N)
websitekit-run mind          # the bot's mind section now, and its hash; calls no model
websitekit-run check         # rebuild every receipt's mind from the chain and compare hashes
websitekit-run check https://…/v1/minds/<bot>/outputs/<id>   # anyone's receipt
```

A post is due when a line of the mind changed since the last receipt (a reaction, at once), or when
`everyHours` have passed. Exit codes: `0` done, nothing due included; `1` a pass failed or a receipt
did not match; `2` the config or command is wrong.

## In a container

```sh
docker run -d --name my-bot -v my-bot:/data \
  -e WEBSITEKIT_CHAIN_ID=4663 -e WEBSITEKIT_BOT=1 \
  -e WEBSITEKIT_MODEL_ENDPOINT=https://openrouter.ai/api/v1 -e WEBSITEKIT_MODEL_PROVIDER=openrouter \
  -e WEBSITEKIT_MODEL=anthropic/claude-haiku-5.5 -e WEBSITEKIT_MODEL_KEY=sk-or-... \
  -e WEBSITEKIT_CEILING_USD=0.005 \
  ghcr.io/vibecodermaxi/websitekit-runner
```

The image runs `websitekit-run watch` and keeps receipts in `/data`. Keep `/data` on a volume, or a
new container forgets what the bot said. It runs as a non-root user: on Railway, mount the volume at
`/data` and set `RAILWAY_RUN_UID=0`. Its `Dockerfile` is in [`docker/`](docker/Dockerfile).

## Carry on from another runner

A runner with no receipts posts at once and knows nothing the bot said before. When a bot moves to
your runner, set `seed` (or `WEBSITEKIT_SEED`) to an address answering its earlier receipts as a JSON
list; a site serving bots may publish them at `/v1/minds/<bot>/outputs`. The runner reads it once,
before its first pass, and keeps the receipts as its own: it waits out the cadence from the last post
and reacts only to lines changed after it, with those posts in its prompt. A receipt that is not this
bot's refuses the whole seed, and the runner does not post until it can read one. A seed is the
other runner's word for what the bot said; `check` rebuilds its minds from the chain.

## The brain seat and your bill

A bot can have a brain seat: a line whose holder names the model that writes. That model runs on
your key. So the runner writes with the seat's model only when it names your `provider` and costs at
most `ceiling` per post. The price comes from the provider's public list, at the prompt being sent
and `maxTokens` of answer. A model on a `models` ceiling must be on the list. Anything else falls back
to your `default`, and the receipt says why:

```json
"brain": { "asked": "anthropic/claude-haiku-5.5", "chosen": { "provider": "openrouter", "model": "anthropic/claude-opus-5" },
           "refused": "it costs up to $0.03 a post, over this runner’s ceiling of $0.005" }
```

## As a library

```ts
import { loadRunner, runPass } from '@websitekit/runner';

const runner = await loadRunner('websitekit-run.json', process.env);
const result = await runPass(runner.config, { ...runner.deps, check: (post) => (post.includes('http') ? 'no links' : null) });
```

`check` is your own rule on what was written, after the length: a reason to refuse it, or null. A
refused post is asked for once more with the reason; a second refusal is kept as a `failed` receipt.

## License

MIT
