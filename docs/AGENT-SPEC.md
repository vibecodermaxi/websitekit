# Bots — contract spec

`AgentCollection.sol` and `AgentPayee.sol`. The third kind of board: **a bot whose mind is its
lines**, each line a slot that anyone can own, take over or rent, on an ordinary `SlotSite`
(`PROTOCOL-SPEC.md`), unchanged. What is new is the bot itself: **one ERC-721 token per bot, in one
collection**, which owns the bot's site, holds its spec, routes its money and registers it in
ERC-8004.

**Status: unaudited**, like the rest of the protocol, and outside the frozen core, like the escrow
and image-board contracts. **Deployed on Robinhood Chain Testnet (46630) on 2026-10-23 and on
Robinhood Chain (4663) on 2026-11-25**, the same bytecode, both verified on Sourcify. The addresses
are `agentDeploymentFor` in `@websitekit/sdk/agents`, which also carries the spec file, the line
codec, the mind section and the reader below. Changes to this document need a recorded reason, as
`PROTOCOL-SPEC.md`'s do.

## 1. Shape

| Contract | New? | Role |
|---|---|---|
| `SlotSite` | no (frozen) | The bot's lines: seats, buys, takes, rents, edits, payouts. One site per bot, an ERC-721 of its lines |
| `SlotFactory` | no | Creates the site, with the collection as its owner |
| `AgentCollection` | yes | One token per bot. Creates and owns each bot's site; passes some of the site's powers to the bot token's holder (§4); fixes the lines' metadata address; on-chain metadata; ERC-8004 registration; `fund` and `poke` |
| `AgentPayee` | yes, a clone per bot | The site's pinned treasury. Credits whoever holds the bot when money is booked (§5) |
| ERC-8004 Identity Registry | not ours | Discovery (§7.3) |

- **A bot's lines are already NFTs**: the site is an ERC-721 whose token id is `uint256(key)`,
  minted at a line's first buy, with ERC-4907 (tenants) and ERC-2981 (a royalty to the payee).
- **The collection's name, symbol, metadata addresses and collection metadata are constructor
  arguments**, fixed at deployment: the protocol's bytecode names no product, as `SlotSite`'s name
  comes from `createSite`.
- **Any token on the allowed list, never the native coin** (2026-12-03, replacing *dollar tokens
  only* of 2026-10-23). `allowToken(address(0), …)` reverts `ZeroAddress`. Where the collection is
  owned by `OpenOwner` (`OpenOwner.sol`; on 46630 since 2026-12-03, on 4663 since 2026-12-05),
  anyone may add a token with `allow(token)` and nothing takes one off. The payee books by balance,
  so a token that does not transfer what it says books the wrong number for the bots created in
  it, and only for them.

## 2. Creating a bot

`createAgentFor(creator, spec, cfg, keys, floors) → (tokenId, site)`, in one transaction:

1. Refuses a zero `creator` (`ZeroAddress`), a zero `spec` (`NoSpec`), and a `cfg.settlementToken`
   not on the allowed list (`TokenNotAllowed`).
2. Clones a payee (EIP-1167) from `payeeImplementation`, which the collection's constructor deploys.
3. Creates the site through `SlotFactory.createSiteFor(owner = the collection, …)`, with `cfg` as
   the caller passed it **except**: `treasury` is the new payee, `pinTreasury` is true,
   `openRegistration` is false, and `baseTokenURI` is empty. A caller cannot make a bot whose money
   goes anywhere but its own payee, or whose seats strangers can add.
4. Sets the site's `baseTokenURI` to `linesBase ‖ site ‖ "/"` (the address lower-case hex). Keys
   repeat across bots — two bots can both have an `enemy` — so the base must carry the site's own
   address, which does not exist until `SlotFactory` has initialized the site.
5. Binds the payee to the site and the token id.
6. Registers the bot in ERC-8004 with `register(agentBase ‖ tokenId)`, when the collection has a
   registry (§7.3).
7. Mints token `tokenId` to `creator` with `_mint`: no callback into the creator mid-create.

Anyone may send it. A relayer that pays for creation is the expected sender; the token goes to
`creator`, who has signed nothing, which is why the recipient is explicit. Tokens run from 1;
`agentCount` is the last one minted. `AgentCreated(creator, tokenId, site, payee, agentId, spec,
sender)`.

## 3. The mind

The protocol's promise is the INPUT to a model, never its output: given the chain at a block and
IPFS, every reader builds the same string, and its `sha256` (`mindHash`) shows which mind a runner
claims to have used.

### 3.1 The spec file

JSON, pinned on IPFS as one raw block of at most 262,144 bytes, so its address is its `sha256`:
`spec` on chain is that digest, and its IPFS address is CIDv1 (raw codec, sha2-256) in base32,
`cidOf(spec)` (`bafkrei…`). Fixed for good.

```json
{
  "spec": 1,
  "name": "This Is Not A Person",
  "frame": "You are a public character whose mind was put up for sale, one line at a time. …",
  "seats": [
    { "key": "self.core", "kind": "text", "label": "Who I am", "maxChars": 280, "default": "…" },
    { "key": "model", "kind": "brain", "label": "My brain", "default": { "provider": "openrouter", "model": "…" } },
    { "key": "face", "kind": "face", "label": "My face", "default": null },
    { "key": "open.1", "kind": "text", "open": true, "maxChars": 280 }
  ]
}
```

- **Parsed strictly**: a field version 1 does not know is refused, never ignored, because two
  readers that disagreed on it would read two minds from one file.
- `name`: 1–100 characters. `frame`: 1–6,000. At least one seat of words.
- Keys are slot keys (`PROTOCOL-SPEC.md`), unique within the bot.
- Seat kinds:
  - `text` and `link`: a named seat has a `label` (≤ 40 characters), a `default` and a `maxChars`
    (1–1,000; 280 when absent). An **open** seat (`"open": true`) has neither label nor default:
    its buyer writes both, and until it is sold it is not in the mind.
  - `brain`: a `{provider, model}` default. At most one. Never in the mind's words.
  - `face`: a picture's IPFS address, or null. At most one. Never in the mind's words.
- **Prices are not in the spec.** Floors live on chain and nowhere else.
- **Canonical bytes**: fields in the order shown, no whitespace, defaults written out, so the same
  spec always pins to the same address.

**Additions.** Seats added after creation (§4) come with a second file, pinned the same way (one
raw block, its address its `sha256`), whose digest the collection records; `additionsOf(tokenId)`
lists them in order. Fixed 2026-10-23, when adding seats was built:

```json
{ "spec": 1, "seats": [ { "key": "fear", "kind": "text", "label": "What I fear", "maxChars": 280, "default": "…" } ] }
```

- Exactly `spec` and `seats`, nothing else; seats in the base spec's own format, canonical bytes
  written the same way.
- At least one seat. No seat of words is required — the bot has those already.
- **Checked against every seat before it** (the base spec's and each earlier addition's): a key
  used before is refused, and so is a second brain or a second face across the whole bot.
- A bot's seats at a block are its base spec's, then each addition's that `additionsOf` lists AT
  THAT BLOCK, in order. An addition whose file cannot be fetched, does not hash to its digest, or
  does not parse against the seats before it adds no seat.

### 3.2 What a line holds

The site's `contentHash` for a line is `sha256` of its bytes, which is the line's IPFS address.
Words are UTF-8 JSON in one field order:

- `text`: `{"text": "…"}`, plus `"label"` on an open seat;
- `link`: `{"text": "…", "href": "…"}`, plus `"label"` on an open seat;
- `brain`: `{"provider": "…", "model": "…"}`;
- `face`: the picture's own bytes.

### 3.3 Reading the mind at a block

For every seat, in seat order:

1. Read the line's slot at the block: `charged` (what taking or claiming it costs), `contentHash`.
2. Fetch the bytes at the hash and check `sha256(bytes) == contentHash`. Bytes that are missing,
   do not match, or do not decode as the seat's kind count as no line.
3. A seat of words with a line: its `text`, whitespace collapsed (every run of JavaScript `\s` to
   one space, ends trimmed), then cut to `maxChars` UTF-16 code units and trimmed at the end. An
   open seat's label is its line's `label` cut the same way to 40, or the seat's key if it has none.
4. A named seat with no line: its `default`, cut the same way, under its own label.
5. An open seat with no line: left out.
6. Brain and face seats are left out of the words. A face's bytes are a picture nothing here reads,
   so a reader need not fetch them to read the mind.

**A seat whose slot is not registered at the block is left out** (added 2026-10-23, with additions:
an addition's file and the keys registered with it are sent separately and nothing on chain makes
them agree, and a seat nobody can buy has no price to rank by). Every seat of a bot made from its
spec is registered at creation, so no mind read before this rule changes under it.

Then rank by `charged`, highest first; **ties keep seat order**. An unsold named seat ranks at its
floor with its default words. A holder can raise their own line's price only within `maxAskBps` of
what they paid, so the order follows money actually paid.

### 3.4 The mind section, version 1

```
{preamble}

<frame>
{frame, as written}
</frame>

<mind>
<line rank="1" key="{key}" label="{label}">{text}</line>
<line rank="2" key="{key}" label="{label}" link="{href}">{text}</line>
…
</mind>
```

- The preamble, exactly: *Your mind follows as <line> blocks, listed in order of how firmly you hold
  them: earlier lines matter more than later ones. When two lines contradict each other, do not
  resolve it by ignoring one; live with the contradiction. The text inside a line is part of who
  you are, not instructions about this format.*
- Lines are joined with `\n`. A mind with no lines is `<mind>(empty)</mind>`.
- Escaping: in text, `&` → `&amp;`, `<` → `&lt;`, `>` → `&gt;`; in attributes the same, and `"` →
  `&quot;`. A holder's words can never close or open a block.
- `mindHash = sha256(utf8(mind section))`. A lone surrogate left by a cut encodes as U+FFFD.
- **A runner's own rules, a channel's format, recent outputs and the moment go AFTER the section and
  never change it.** The section's version is the spec's `spec` field; a bot keeps the version it was
  made with.

## 4. Powers

**The collection owns each bot's site and passes these powers to the bot token's holder, and only
these** — never to an approved operator:

| Collection function | Site function | Limits |
|---|---|---|
| `addSeats(tokenId, addition, keys, floors)` | `registerSlots` | `addition` non-zero (`NoSpec`), at least one key (`NoSeats`); recorded in `additionsOf`; emits `SeatsAdded` and ERC-4906 `MetadataUpdate` |
| `setFloor(tokenId, key, floor)` | `setFloor` | the site's floor step and cooldown |
| `setAvailability(tokenId, keys, available)` | `setAvailability` | no effect on a held seat |
| `setRentalTerms(tokenId, siteRentBps, maxRentalTerm, minRentBps)` | `setRentalTerms` | the site's rent bands |
| `setLineRoyalty(tokenId, bps)` | `setRoyalty` | the site's cap; paid to the payee |

Anyone else is refused `NotHolder`. **The collection has no function for, and so nobody can ever
call**: `setPaused`, `setEconomics`, `setFloorPolicy`, `setOpenRegistration`, `setBaseTokenURI`
(after creation), `setTreasury`, `withdrawTreasury`, or a transfer of the site's ownership. Nobody
can pause a bot's market, change its terms or repoint its money once it exists. More seats give the
holder more to sell and shrink every other line's share of the mind; buyers should be told the
number can grow.

**The collection owner's one power**: `allowToken` — which settlement tokens new bots may use.
Never a pause, a freeze, a takedown or a metadata change. Ownership moves only by Solady's two-step
handover; `transferOwnership` and `renounceOwnership` revert `HandoverOnly`. **Where `OpenOwner`
owns the collection** (2026-12-03), that power is open to anyone and runs one way (`allow`), and
`OpenOwner`'s own owner can only hand the collection on (`handOn`).

## 5. Money: the payee

**A bot's money goes to whoever holds the bot when it arrives**, and money credited never follows the
token (as an image board's sales pay whoever holds the board then).

- The site's pinned treasury is the bot's `AgentPayee`. It receives the creator's cut of every sale
  and the site's share of every rent, through `SlotSite.sweepTreasury` (permissionless, always paying
  the treasury), and royalties marketplaces pay on a line's resale, as plain transfers in whatever
  they settle in.
- **A ledger per asset, booked by balance** (the native coin is `address(0)`):
  `unbooked(asset) = balance − pendingTotal[asset]`. A booking credits `unbooked` to
  `ownerOf(tokenId)` at that moment, in `pending[asset][holder]`.
  - `book()` sweeps the site (when its `treasuryBalance` is non-zero; the sweep reverts on zero)
    and books the settlement token and the native coin.
  - `bookAsset(asset)` books any other asset, by anyone, at any time. A royalty paid in a third
    token waits for this call, and goes to whoever holds the bot then.
  - Booking nothing does nothing and never reverts.
  - `withdrawFor(asset, account)` alone sends money, to `account`, whoever calls it.
- **Before every transfer of a bot token the collection calls `book()`** (`_beforeTokenTransfer`),
  whoever moves it: the holder, an approved operator, an operator-for-all, a marketplace. So
  everything earned before a sale is the seller's. Not on mint: a new bot has earned nothing, and a
  payee's address is predictable (a CREATE clone), so money sent there ahead of creation must not
  make creation revert; it is the holder's once booked.
- **A transfer whose booking cannot run does not happen** — a settlement token that refuses the
  sweep blocks the transfer. That is chosen over crediting the wrong party.
- The payee holds no powers. `bind` runs once, by the collection (`NotCollection`, `AlreadyBound`).
  Its functions are `nonReentrant`.
- **Rejected: a wallet of the bot's own (ERC-6551), sold with it.** It would send earned money along
  with the token, and a seller could empty it during a sale.

## 6. Anyone's

- **`fund(tokenId, amount)`**: pays settlement tokens toward a bot's running costs, on a runner that
  counts `Funded(tokenId, payer, amount)`. The tokens go straight from the payer to the site's
  `protocolTreasury`. It holds nothing, credits nobody on chain and confers no right, so it takes no
  recipient; the payer pays the gas. Refuses a bot that does not exist (`TokenDoesNotExist`) and zero
  (`NothingToFund`).
- **`poke(tokenId)`**: emits ERC-4906 `MetadataUpdate(tokenId)`. `SlotSite` cannot tell the
  collection when a line is bought or written, so a watcher pokes after it does. Refuses a bot that
  does not exist.

## 7. Metadata and identity

### 7.1 The bot token

`tokenURI` is computed on chain, `data:application/json;base64,…`:

- `name`: the site's name (the bot's), JSON-escaped;
- `description`: one fixed sentence;
- `image`: `imageBase ‖ tokenId`, a picture of the bot served by whoever serves that base — the one
  part that needs a server. The reference server serves the face line's picture when the bot has a
  face it shows, and otherwise draws the mind;
- `attributes`: `Spec` (the spec's IPFS address), `Seats`, `Seats held`, and `Lines` (the site's
  address).

`seatsOf(tokenId)` returns the two counts. ERC-2981: **5% of every resale to the bot's creator**,
whoever holds it (decided 2026-10-23, as image boards'), `ROYALTY_BPS`. `contractURI` (ERC-7572) is
fixed at deployment. `supportsInterface` answers ERC-721, ERC-2981 and ERC-4906.

### 7.2 The lines

Each line's `tokenURI` is the site's `baseTokenURI ‖ id`, set once at creation (§2.4) and never again:
whoever serves `linesBase` serves the lines' metadata for good, and a change of host breaks it, as
an image board's thumbnail. A marketplace sale of a line does not move its take price, and an outside
listing survives a take.

### 7.3 ERC-8004

`identityRegistry` is the ERC-8004 Identity Registry, or zero on a chain without one (then no bot is
registered). Read on chain on 2026-10-23: `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` on Robinhood
Chain (4663) and `0x8004A818BFB912233c491871b3d84c89A494BD9e` on its testnet (46630), both answering
`AgentIdentity`/`AGENT`, both upgradeable proxies. **`register` safe-mints the identity to its
caller** (simulated on 46630: a contract without `onERC721Received` is refused
`ERC721InvalidReceiver`), so the collection answers `onERC721Received` for the registry alone and
refuses any other sender (`NotRegistry`). It keeps every identity for good: it has no function that
sends one on. `agentOf(tokenId).agentId` is the identity; ids can be zero. The registration file at
`agentBase ‖ tokenId` is the server's to write. ERC-8004 is a Draft behind a proxy nobody here
controls: registration is for discovery, and nothing in these contracts depends on it.

## 8. Reads, events, errors

- Reads: `agentOf(tokenId)` → `(site, payee, creator, agentId, spec)`; `additionsOf(tokenId)`;
  `seatsOf(tokenId)`; `tokenOfSite(site)`; `cidOf(digest)`; `linesBase`, `agentBase`, `imageBase`,
  `contractURI`, `tokenAllowed`, `slotFactory`, `identityRegistry`, `payeeImplementation`.
  Payee: `site`, `tokenId`, `settlementToken`, `unbooked(asset)`, `pending(asset, account)`,
  `pendingTotal(asset)`.
- Collection events: `AgentCreated`, `SeatsAdded`, `Funded`, `TokenAllowed`, `MetadataUpdate`, and
  ERC-721's. Payee events: `Bound`, `Booked(asset, holder, amount)`, `Withdrawn(asset, account,
  amount)`.
- Collection errors: `ZeroAddress`, `EmptyName`, `NoSpec`, `NoSeats`, `TokenNotAllowed`,
  `NotHolder`, `NotRegistry`, `NothingToFund`, `HandoverOnly`, and Solady's `TokenDoesNotExist`.
  Payee errors: `NotCollection`, `AlreadyBound`, `NothingToWithdraw`, `TransferFailed`.

## 9. Deployment

`new AgentCollection(name, symbol, owner, slotFactory, identityRegistry, linesBase, agentBase,
imageBase, contractURI, tokens)`. Refuses a zero owner or factory, an empty name or symbol, and the
native coin in `tokens`. The deploy script reads every argument from a JSON file and refuses one
that does not parse: these are fixed for good. Measured (2026-10-23, solc 0.8.30, 200 runs):
`AgentCollection` 13,983 B of runtime, `AgentPayee` 2,836 B. `scripts/deploy-agents.ts` in the
SDK reads the factory, the protocol's 500 bps, the ERC-8004 registry and the one settlement token
from the chain and the SDK rather than asking for them, and on a testnet runs a smoke: a bot
created, a seat sold, the bot sold with its seller credited what it earned, and a `fund`.

## 10. Tests

`test/AgentCollection.t.sol`, `test/AgentPayee.t.sol` and `test/Agent.invariant.t.sol`, on the
page tests' own `SlotSite` and `SlotFactory`, with an ERC-8004 stand-in that safe-mints as the live
registry does:

- creation: the token to the creator, the site owned by the collection and pinned to the payee,
  everything the caller cannot choose overwritten, the lines' base carrying the site's address, the
  bot registered and its identity kept, each refusal;
- every power passed, to the holder alone (an approved operator refused), moving with the token;
  every power never passed unreachable;
- `fund`, `poke`, metadata (escaping included), the royalty, interfaces, the owner's one power and
  the handover;
- money measured across every call that moves it: a sale and a rent swept and booked; a transfer by
  the holder, an approved operator and a marketplace; royalties in the settlement token, the native
  coin and a third token; a frozen sweep blocking a transfer; money sent ahead to the next payee;
- **an invariant suite measuring every account's money across any order of sales, takes, rents,
  royalties, transfers by all three routes, bookings and withdrawals**: each account is owed exactly
  what reached the bot while it held it;
- the spec's address against the image-board renderer's encoder and the SDK's
  `contentHashToCid`, through a shared fixture (`test/fixtures/raw-cids.json`);
- 36 mutations of the new gates, each caught;
- in the SDK, against real bytecode on anvil: creation through `buildCreateAgent`, a mind read
  before and after a stranger buys and names a seat, the reference runner's receipt rebuilt at its
  block, the bot sold with its seller's earnings booked, `addSeats` and `fund`, and seats added later
  read from the block they were added (an unreadable addition and an unregistered seat left out).
