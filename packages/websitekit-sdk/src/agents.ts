/**
 * `@websitekit/sdk/agents` — bots whose minds are their lines (`AGENT-SPEC.md`).
 *
 * A bot is one token in an `AgentCollection`, which creates and owns the bot's `SlotSite` (its lines)
 * and pins the site's money to the bot's `AgentPayee`. This entry holds the contracts' ABIs and
 * builders, the spec file, the line codec, the mind section and the reader every runner uses, and a
 * reference runner. Its own entry because its names (`readMind`, `Seat`) are generic.
 *
 * The protocol's promise is the INPUT to a model: from the chain at a block and IPFS, anyone builds
 * the same mind section, and its `sha256` shows which mind a runner read. What a runner adds after
 * it — rules, a channel's format, a conversation — and which model it calls are its own.
 */
import { sha256, zeroAddress, type Abi, type Address, type Hex, type PublicClient } from 'viem';

import agentCollectionAbiJson from './abi/AgentCollection.json';
import agentPayeeAbiJson from './abi/AgentPayee.json';
import { parseAddition, parseSpec, type BotSpec, type Seat } from './bot-spec';
import { contentHashToCid } from './content';
import { slotKey, slotKeys } from './keys';
import { mindAt, type LineBytes, type Mind } from './mind-read';
import type { SiteRef } from './reads';
import { siteConfigOf, type CallRequest, type SiteConfigOptions, type SiteConfigTuple } from './writes';

export * from './bot-spec';
export * from './bot-line';
export * from './mind-section';
export * from './mind-read';
export * from './mind-schedule';
export * from './model-prices';

export const AGENT_COLLECTION_ABI = agentCollectionAbiJson as Abi;
export const AGENT_PAYEE_ABI = agentPayeeAbiJson as Abi;

/** ERC-2981 on a bot token's resale, to its creator: `AgentCollection.ROYALTY_BPS`. */
export const AGENT_ROYALTY_BPS = 500n;

// ---------------------------------------------------------------------------
// Deployments
// ---------------------------------------------------------------------------

export interface AgentDeployment {
  chainId: number;
  collection: Address;
  /** The `SlotFactory` the collection creates every bot's site through. */
  slotFactory: Address;
  /** The ERC-8004 Identity Registry it registers bots in; null where it registers none. */
  identityRegistry: Address | null;
}

/**
 * Robinhood Chain Testnet, deployed 2026-10-23 and verified on Sourcify (both contracts an exact
 * match). Its lines, ERC-8004 files and pictures point at `http://localhost:3200/…`: testnet is
 * breakable, and a collection is redeployed when a testnet host exists.
 */
export const ROBINHOOD_TESTNET_AGENTS: AgentDeployment = {
  chainId: 46630,
  collection: '0x64a20ace1a1b47865c83b1c571faad740de77f95',
  slotFactory: '0x95f55c8f81518202f88779bdc377bb077852b0cd',
  identityRegistry: '0x8004A818BFB912233c491871b3d84c89A494BD9e',
};

/**
 * Robinhood Chain, deployed 2026-11-25 (*PageMarkets Bots*, `PMBOT`, owned by the operator's wallet) and
 * verified on Sourcify (both contracts an exact match). The same bytecode as testnet's, rehearsed first
 * on a fork of 4663; settles in USDG; its lines, ERC-8004 files and pictures point at
 * `https://pagemarkets.com/v1/…` for good.
 */
export const ROBINHOOD_MAINNET_AGENTS: AgentDeployment = {
  chainId: 4663,
  collection: '0xe32dd6c1a1bcbf2e3f85ce03927d91c9755b5902',
  slotFactory: '0x939eb0ab90f7c8b3889d8950d54b2edf7a0fb21f',
  identityRegistry: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432',
};

/** By chain; `agentDeploymentFor` throws for a chain without one. */
export const AGENT_DEPLOYMENTS: Readonly<Record<number, AgentDeployment>> = {
  4663: ROBINHOOD_MAINNET_AGENTS,
  46630: ROBINHOOD_TESTNET_AGENTS,
};

export function agentDeploymentFor(chainId: number): AgentDeployment {
  const found = AGENT_DEPLOYMENTS[chainId];
  if (!found) throw new Error(`websitekit/agents: no agents collection is deployed on chain ${chainId}`);
  return found;
}

/**
 * The ERC-8004 Identity Registry where it is live, read on chain on 2026-10-23 (both answer
 * `AgentIdentity`/`AGENT`; both are upgradeable proxies nobody here controls).
 */
export const ERC8004_IDENTITY_REGISTRIES: Readonly<Record<number, Address>> = {
  4663: '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432',
  46630: '0x8004A818BFB912233c491871b3d84c89A494BD9e',
};

// ---------------------------------------------------------------------------
// The spec file
// ---------------------------------------------------------------------------

/** A spec's IPFS address from the digest the collection records: CIDv1, raw, sha2-256. */
export function specCid(spec: Hex): string {
  return contentHashToCid(spec);
}

/**
 * A bot's spec from its digest: fetched by its address, checked against the digest, and parsed
 * strictly. Null when no bytes come back that hash right; a parse failure throws — a spec on chain
 * that does not parse is not a mind any runner can read.
 */
export async function loadSpec(spec: Hex, fetchCid: (cid: string) => Promise<Uint8Array | null>): Promise<BotSpec | null> {
  const bytes = await fetchCid(specCid(spec)).catch(() => null);
  if (!bytes || sha256(bytes).toLowerCase() !== spec.toLowerCase()) return null;
  const parsed = parseSpec(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
  if (!parsed.ok) throw new Error(`websitekit/agents: the spec at ${specCid(spec)} does not parse: ${parsed.problems.join('; ')}`);
  return parsed.spec;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface AgentRecord {
  site: Address;
  payee: Address;
  creator: Address;
  /** The bot's ERC-8004 identity. Meaningful when the collection has a registry; can be zero. */
  agentId: bigint;
  /** `sha256` of the spec file — `specCid` gives its address. */
  spec: Hex;
}

export async function readAgent(client: PublicClient, collection: Address, tokenId: bigint): Promise<AgentRecord> {
  const row = (await client.readContract({ address: collection, abi: AGENT_COLLECTION_ABI, functionName: 'agentOf', args: [tokenId] })) as AgentRecord;
  return { site: row.site, payee: row.payee, creator: row.creator, agentId: row.agentId, spec: row.spec };
}

/** Seats added after creation: each addition's spec digest, in order, as of `block` (the head when absent). */
export async function readAdditions(client: PublicClient, collection: Address, tokenId: bigint, block?: bigint): Promise<Hex[]> {
  return [
    ...((await client.readContract({
      address: collection,
      abi: AGENT_COLLECTION_ABI,
      functionName: 'additionsOf',
      args: [tokenId],
      blockNumber: block,
    })) as Hex[]),
  ];
}

/**
 * An addition's seats from its digest, fetched and checked as `loadSpec` checks a spec, and read
 * against the seats before it. Null when no bytes that hash right come back or they do not parse:
 * such an addition adds no seat (`AGENT-SPEC.md` §3.3), so whatever a holder records, the bot's mind
 * stays readable.
 */
export async function loadAddition(
  digest: Hex,
  before: readonly Seat[],
  fetchCid: (cid: string) => Promise<Uint8Array | null>,
): Promise<Seat[] | null> {
  const bytes = await fetchCid(specCid(digest)).catch(() => null);
  if (!bytes || sha256(bytes).toLowerCase() !== digest.toLowerCase()) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return null;
  }
  const parsed = parseAddition(raw, before);
  return parsed.ok ? parsed.addition.seats : null;
}

/**
 * A bot's seats at a block: its base spec's, then each addition's that the collection had recorded
 * by that block, in order (`AGENT-SPEC.md` §3.1). Read at the SAME block as the mind it is for, so a
 * seat added after it is never read before it existed.
 */
export async function seatsAt(
  client: PublicClient,
  agent: { collection: Address; tokenId: bigint },
  base: Pick<BotSpec, 'seats'>,
  fetchCid: (cid: string) => Promise<Uint8Array | null>,
  block: bigint,
): Promise<Seat[]> {
  const seats = [...base.seats];
  for (const digest of await readAdditions(client, agent.collection, agent.tokenId, block)) {
    seats.push(...((await loadAddition(digest, seats, fetchCid)) ?? []));
  }
  return seats;
}

/**
 * A collection bot's mind at a block — its seats as of that block, then `mindAt` — the read any
 * runner of an Agents-collection bot makes. The block is fixed first, so the seats and the lines are
 * one moment.
 */
export async function agentMindAt(
  client: PublicClient,
  agent: { collection: Address; tokenId: bigint; ref: SiteRef },
  spec: Pick<BotSpec, 'frame' | 'seats'>,
  fetchCid: (cid: string) => Promise<Uint8Array | null>,
  bytes: LineBytes,
  block?: bigint,
): Promise<{ mind: Mind; section: string; mindHash: Hex; seats: Seat[] }> {
  const atBlock = block ?? (await client.getBlockNumber({ cacheTime: 0 }));
  const seats = await seatsAt(client, agent, spec, fetchCid, atBlock);
  return { ...(await mindAt(client, agent.ref, { frame: spec.frame, seats }, bytes, atBlock)), seats };
}

export async function readSeats(client: PublicClient, collection: Address, tokenId: bigint): Promise<{ total: bigint; held: bigint }> {
  const [total, held] = (await client.readContract({ address: collection, abi: AGENT_COLLECTION_ABI, functionName: 'seatsOf', args: [tokenId] })) as [bigint, bigint];
  return { total, held };
}

/** The bot whose lines a site is: zero when no bot of this collection's. */
export function readTokenOfSite(client: PublicClient, collection: Address, site: Address): Promise<bigint> {
  return client.readContract({ address: collection, abi: AGENT_COLLECTION_ABI, functionName: 'tokenOfSite', args: [site] }) as Promise<bigint>;
}

export function readAgentCount(client: PublicClient, collection: Address): Promise<bigint> {
  return client.readContract({ address: collection, abi: AGENT_COLLECTION_ABI, functionName: 'agentCount' }) as Promise<bigint>;
}

/** What `account` is credited in `asset` on a bot's payee (`address(0)` is the native coin). */
export function readPayeePending(client: PublicClient, payee: Address, asset: Address, account: Address): Promise<bigint> {
  return client.readContract({ address: payee, abi: AGENT_PAYEE_ABI, functionName: 'pending', args: [asset, account] }) as Promise<bigint>;
}

/** What a payee holds of `asset` that nobody is credited with yet — the current holder's at the next booking. */
export function readPayeeUnbooked(client: PublicClient, payee: Address, asset: Address): Promise<bigint> {
  return client.readContract({ address: payee, abi: AGENT_PAYEE_ABI, functionName: 'unbooked', args: [asset] }) as Promise<bigint>;
}

// ---------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------

export type CreateAgentOptions = Omit<SiteConfigOptions, 'treasury' | 'pinTreasury' | 'openRegistration' | 'defaultFloor' | 'baseTokenURI'> & {
  collection: Address;
  /** Who the bot's token is minted to. Explicit: whoever sends this may only be paying. */
  creator: Address;
  /** `sha256` of the pinned spec file. */
  spec: Hex;
};

/**
 * The collection overwrites these whatever is sent — the bot's new payee is the treasury, pinned; no
 * open registration; the lines' base set from the site's own address — so they are sent empty.
 */
const OVERWRITTEN = {
  treasury: zeroAddress,
  pinTreasury: true,
  openRegistration: false,
  defaultFloor: 0n,
  baseTokenURI: '',
};

/** `createAgentFor`: the site's set-up, checked as `buildCreateSite` checks it, and the bot's spec. */
export function buildCreateAgent(o: CreateAgentOptions): CallRequest<'createAgentFor', [Address, Hex, SiteConfigTuple, Hex[], bigint[]]> {
  if (!/^0x[0-9a-fA-F]{64}$/.test(o.spec) || /^0x0{64}$/.test(o.spec)) throw new Error('websitekit/agents: a bot needs its spec’s sha256');
  const { collection, creator, spec, ...site } = o;
  const { config, keys, floors } = siteConfigOf({ ...site, ...OVERWRITTEN });
  return { address: collection, abi: AGENT_COLLECTION_ABI, functionName: 'createAgentFor', args: [creator, spec, config, keys, floors] };
}

/** New seats, by key and floor, with `addition` — the digest of the spec file that names them. */
export function buildAddSeats(o: {
  collection: Address;
  tokenId: bigint;
  addition: Hex;
  seats: Readonly<Record<string, bigint>>;
}): CallRequest<'addSeats', [bigint, Hex, Hex[], bigint[]]> {
  const names = Object.keys(o.seats);
  return {
    address: o.collection,
    abi: AGENT_COLLECTION_ABI,
    functionName: 'addSeats',
    args: [o.tokenId, o.addition, slotKeys(names), names.map((n) => o.seats[n]!)],
  };
}

export function buildSetSeatFloor(o: { collection: Address; tokenId: bigint; key: string; floor: bigint }): CallRequest<'setFloor', [bigint, Hex, bigint]> {
  return { address: o.collection, abi: AGENT_COLLECTION_ABI, functionName: 'setFloor', args: [o.tokenId, slotKey(o.key), o.floor] };
}

export function buildSetSeatAvailability(o: {
  collection: Address;
  tokenId: bigint;
  keys: readonly string[];
  available: boolean;
}): CallRequest<'setAvailability', [bigint, Hex[], boolean]> {
  return { address: o.collection, abi: AGENT_COLLECTION_ABI, functionName: 'setAvailability', args: [o.tokenId, slotKeys(o.keys), o.available] };
}

export function buildSetBotRentalTerms(o: {
  collection: Address;
  tokenId: bigint;
  siteRentBps: bigint;
  maxRentalTerm: bigint;
  minRentBps: bigint;
}): CallRequest<'setRentalTerms', [bigint, bigint, bigint, bigint]> {
  return {
    address: o.collection,
    abi: AGENT_COLLECTION_ABI,
    functionName: 'setRentalTerms',
    args: [o.tokenId, o.siteRentBps, o.maxRentalTerm, o.minRentBps],
  };
}

/** The royalty marketplaces are asked to pay on a LINE's resale, to the bot's payee. */
export function buildSetLineRoyalty(o: { collection: Address; tokenId: bigint; bps: bigint }): CallRequest<'setLineRoyalty', [bigint, bigint]> {
  return { address: o.collection, abi: AGENT_COLLECTION_ABI, functionName: 'setLineRoyalty', args: [o.tokenId, o.bps] };
}

/** Pays toward a bot's running costs. The collection pulls the settlement token: approve it first. */
export function buildFundAgent(o: { collection: Address; tokenId: bigint; amount: bigint }): CallRequest<'fund', [bigint, bigint]> {
  if (o.amount <= 0n) throw new Error('websitekit/agents: fund something');
  return { address: o.collection, abi: AGENT_COLLECTION_ABI, functionName: 'fund', args: [o.tokenId, o.amount] };
}

export function buildPokeAgent(o: { collection: Address; tokenId: bigint }): CallRequest<'poke', [bigint]> {
  return { address: o.collection, abi: AGENT_COLLECTION_ABI, functionName: 'poke', args: [o.tokenId] };
}

/** Sweeps the bot's site and books the settlement token and the native coin to its holder now. */
export function buildBookPayee(o: { payee: Address }): CallRequest<'book', []> {
  return { address: o.payee, abi: AGENT_PAYEE_ABI, functionName: 'book', args: [] };
}

export function buildBookPayeeAsset(o: { payee: Address; asset: Address }): CallRequest<'bookAsset', [Address]> {
  return { address: o.payee, abi: AGENT_PAYEE_ABI, functionName: 'bookAsset', args: [o.asset] };
}

/** Pays `account` what it is credited in `asset`, whoever sends it. */
export function buildWithdrawFromPayee(o: { payee: Address; asset: Address; account: Address }): CallRequest<'withdrawFor', [Address, Address]> {
  return { address: o.payee, abi: AGENT_PAYEE_ABI, functionName: 'withdrawFor', args: [o.asset, o.account] };
}

// ---------------------------------------------------------------------------
// A reference runner
// ---------------------------------------------------------------------------

export interface RunOnceOptions {
  client: PublicClient;
  ref: SiteRef;
  spec: BotSpec;
  /** Where line bytes come from — `bytesByCid` over any IPFS fetch, or a store of the runner's own. */
  bytes: LineBytes;
  /** The block to read; the head when absent. */
  block?: bigint;
  /**
   * The runner's own call to a model, with a key it pays for. It receives the mind section and adds
   * whatever it adds AFTER it: its rules, a channel's format, recent outputs, the moment.
   */
  complete: (mind: { section: string; mindHash: Hex; mind: Mind }) => Promise<string>;
}

export interface RunReceipt {
  output: string;
  atBlock: bigint;
  /** What anyone can rebuild from the chain at `atBlock` and IPFS, and compare. */
  mindHash: Hex;
  section: string;
}

/**
 * One run: the mind read at one block, its section built, the runner's model asked, and what it read
 * kept beside what it wrote. The receipt is the runner's to publish; its `mindHash` is checkable by
 * anyone, its output is not.
 */
export async function runOnce(o: RunOnceOptions): Promise<RunReceipt> {
  const read = await mindAt(o.client, o.ref, o.spec, o.bytes, o.block);
  const output = await o.complete({ section: read.section, mindHash: read.mindHash, mind: read.mind });
  return { output, atBlock: read.mind.atBlock, mindHash: read.mindHash, section: read.section };
}
