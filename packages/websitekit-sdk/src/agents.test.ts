import * as fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { encodeFunctionData, sha256, zeroAddress, type Address, type Hex } from 'viem';
import { describe, expect, it } from 'vitest';

import {
  AGENT_DEPLOYMENTS,
  agentDeploymentFor,
  buildAddSeats,
  buildCreateAgent,
  buildFundAgent,
  buildSetLineRoyalty,
  buildSetSeatFloor,
  bytesByCid,
  canonicalAddition,
  ERC8004_IDENTITY_REGISTRIES,
  loadAddition,
  loadSpec,
  seatsAt,
  specCid,
  type CreateAgentOptions,
  type Seat,
} from './agents';
import { ROBINHOOD_MAINNET, ROBINHOOD_TESTNET } from './addresses';
import { slotKey } from './keys';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const COLLECTION = '0x00000000000000000000000000000000000000c0' as Address;
const CREATOR = '0x00000000000000000000000000000000000000c1' as Address;
const TOKEN = '0x00000000000000000000000000000000000000d0' as Address;
const SPEC = sha256(new TextEncoder().encode('a spec')) as Hex;

const OPTIONS: CreateAgentOptions = {
  collection: COLLECTION,
  creator: CREATOR,
  spec: SPEC,
  name: 'Gerald',
  symbol: 'MIND',
  settlementToken: TOKEN,
  economics: { takeBps: 13_000n, payoutBps: 11_000n, reversionBps: 9_500n, maxReversionWeeks: 12n, cooldownSecs: 900n },
  rentals: { siteRentBps: 2_000n, maxRentalTerm: 1_209_600n, minRentBps: 25n },
  floorPolicy: { floorDeltaBps: 2_000n, floorChangeCooldown: 86_400n, maxAskBps: 40_000n },
  slots: { 'self.core': 25_000_000n, enemy: 10_000_000n },
  royaltyBps: 500n,
};

/**
 * The spec's address from its digest, as `AgentCollection.cidOf` writes it on chain. The fixture is
 * shared with the contracts' test (`AgentCollection.t.sol`), which asserts the same rows from its end.
 */
describe('a spec’s address, pinned with the contract', () => {
  const fixture = JSON.parse(
    fs.readFileSync(path.resolve(__dirname, '../../websitekit-contracts/test/fixtures/raw-cids.json'), 'utf-8'),
  ) as { vectors: Array<{ digest: Hex; cid: string }> };

  it('is the raw CID of the digest, for every row the contract also checks', () => {
    expect(fixture.vectors.length).toBeGreaterThan(0);
    for (const { digest, cid } of fixture.vectors) expect(specCid(digest)).toBe(cid);
  });
});

describe('buildCreateAgent', () => {
  it('sends what the collection overwrites empty, and the site’s set-up checked', () => {
    const request = buildCreateAgent(OPTIONS);
    expect(request.functionName).toBe('createAgentFor');
    const [creator, spec, config, keys, floors] = request.args;
    expect(creator).toBe(CREATOR);
    expect(spec).toBe(SPEC);
    expect(config).toMatchObject({ treasury: zeroAddress, pinTreasury: true, openRegistration: false, defaultFloor: 0n, baseTokenURI: '' });
    expect(config).toMatchObject({ name: 'Gerald', settlementToken: TOKEN, takeBps: 13_000n, royaltyBps: 500n });
    expect(keys).toEqual([slotKey('self.core'), slotKey('enemy')]);
    expect(floors).toEqual([25_000_000n, 10_000_000n]);
    // Encodes against the real ABI: a struct field out of place throws here.
    expect(() => encodeFunctionData(request as never)).not.toThrow();
  });

  it('refuses a set-up the site would refuse, before anyone pays for the transaction', () => {
    expect(() => buildCreateAgent({ ...OPTIONS, economics: { ...OPTIONS.economics, payoutBps: 9_000n } })).toThrow(/payoutBps/);
  });

  it('refuses a bot with no spec, or a spec that is not a sha256', () => {
    expect(() => buildCreateAgent({ ...OPTIONS, spec: `0x${'0'.repeat(64)}` })).toThrow(/spec/);
    expect(() => buildCreateAgent({ ...OPTIONS, spec: '0x1234' })).toThrow(/spec/);
  });
});

describe('the holder’s calls', () => {
  it('names seats by key, hashed as the site stores them', () => {
    const request = buildAddSeats({ collection: COLLECTION, tokenId: 1n, addition: SPEC, seats: { 'open.2': 5n, 'open.3': 6n } });
    expect(request.args).toEqual([1n, SPEC, [slotKey('open.2'), slotKey('open.3')], [5n, 6n]]);
    expect(buildSetSeatFloor({ collection: COLLECTION, tokenId: 1n, key: 'enemy', floor: 7n }).args).toEqual([1n, slotKey('enemy'), 7n]);
    expect(() => encodeFunctionData(request as never)).not.toThrow();
  });

  it('sets the lines’ royalty by the bot’s token', () => {
    const request = buildSetLineRoyalty({ collection: COLLECTION, tokenId: 2n, bps: 1_000n });
    expect(request.args).toEqual([2n, 1_000n]);
    expect(() => encodeFunctionData(request as never)).not.toThrow();
  });

  it('refuses to fund nothing', () => {
    expect(() => buildFundAgent({ collection: COLLECTION, tokenId: 1n, amount: 0n })).toThrow(/fund/);
    expect(buildFundAgent({ collection: COLLECTION, tokenId: 1n, amount: 3n }).args).toEqual([1n, 3n]);
  });
});

describe('reading', () => {
  it('fetches each line by its address, keyed by the lower-case hash, and skips what fails', async () => {
    const line = new TextEncoder().encode('{"text":"cats"}');
    const hash = sha256(line);
    const asked: string[] = [];
    const bytes = bytesByCid(async (cid) => {
      asked.push(cid);
      if (cid === specCid(hash)) return line;
      throw new Error('gateway down');
    });
    const found = await bytes([hash.toUpperCase().replace('0X', '0x') as Hex, hash, SPEC]);
    expect(asked).toEqual([specCid(hash), specCid(SPEC)]);
    expect(found.get(hash.toLowerCase())).toEqual(line);
    expect(found.has(SPEC.toLowerCase())).toBe(false);
  });

  it('throws on a spec that hashes right and does not parse — no runner can read it', async () => {
    const bad = new TextEncoder().encode('{"spec":1,"name":"x"}');
    await expect(loadSpec(sha256(bad), async () => bad)).rejects.toThrow(/does not parse/);
  });

  const BASE: Seat[] = [
    { key: 'self.core', kind: 'text', label: 'Who I am', maxChars: 280, default: 'A mind at auction.' },
    { key: 'model', kind: 'brain', label: 'My brain', default: { provider: 'openrouter', model: 'some/model' } },
  ];
  const file = (seats: unknown[]) => new TextEncoder().encode(JSON.stringify({ spec: 1, seats }));
  const open2 = { key: 'open.2', kind: 'text', open: true, maxChars: 140 };

  it('reads an addition by its address against the seats before it, and adds nothing it cannot trust', async () => {
    const good = file([open2]);
    const from = (bytes: Uint8Array) => async () => bytes;
    expect(await loadAddition(sha256(good), BASE, from(good))).toEqual([open2]);
    // Bytes that parse but do not hash to the digest, that are not JSON, or that would be a second brain.
    expect(await loadAddition(sha256(file([{ ...open2, key: 'open.9' }])), BASE, from(good))).toBeNull();
    const notJson = new TextEncoder().encode('{"spec":1,');
    expect(await loadAddition(sha256(notJson), BASE, from(notJson))).toBeNull();
    const brain = file([{ ...BASE[1], key: 'model.2' }]);
    expect(await loadAddition(sha256(brain), BASE, from(brain))).toBeNull();
    expect(await loadAddition(sha256(good), BASE, async () => { throw new Error('gateway down'); })).toBeNull();
  });

  it('gives a bot’s seats at a block: the base, then each addition read at that block, an unreadable one adding nothing', async () => {
    const first = file([open2]);
    const lost = file([{ key: 'open.3', kind: 'text', open: true, maxChars: 140 }]);
    // Read against the seats before it, so `open.2` again is refused even though the file is fine alone.
    const again = file([open2, { key: 'enemy', kind: 'text', label: 'My enemy', maxChars: 280, default: 'Pigeons.' }]);
    const third = file([{ key: 'enemy', kind: 'text', label: 'My enemy', maxChars: 280, default: 'Pigeons.' }]);
    const store = new Map([first, again, third].map((b) => [specCid(sha256(b)), b]));
    const asked: unknown[] = [];
    const client = {
      readContract: async (call: { functionName: string; args: unknown[]; blockNumber?: bigint }) => {
        asked.push([call.functionName, call.args, call.blockNumber]);
        return [sha256(first), sha256(lost), sha256(again), sha256(third)];
      },
    } as never;
    const seats = await seatsAt(client, { collection: COLLECTION, tokenId: 7n }, { seats: BASE }, async (cid) => store.get(cid) ?? null, 99n);
    expect(seats.map((s) => s.key)).toEqual(['self.core', 'model', 'open.2', 'enemy']);
    expect(asked).toEqual([['additionsOf', [7n], 99n]]);
  });

  it('pins an addition’s bytes in one order, and they parse back to the same seats', () => {
    const seats: Seat[] = [{ key: 'open.2', kind: 'text', open: true, maxChars: 140 }];
    expect(canonicalAddition({ spec: 1, seats })).toBe('{"spec":1,"seats":[{"key":"open.2","kind":"text","open":true,"maxChars":140}]}');
  });

  it('knows both deployments, each on the factory and registry of its chain, and says so for a chain without one', () => {
    expect(Object.keys(AGENT_DEPLOYMENTS)).toEqual(['4663', '46630']);
    for (const [chainId, protocol] of [[4663, ROBINHOOD_MAINNET], [46630, ROBINHOOD_TESTNET]] as const) {
      expect(agentDeploymentFor(chainId).chainId).toBe(chainId);
      expect(agentDeploymentFor(chainId).slotFactory.toLowerCase()).toBe(protocol.factory.toLowerCase());
      expect(agentDeploymentFor(chainId).identityRegistry).toBe(ERC8004_IDENTITY_REGISTRIES[chainId]);
    }
    expect(() => agentDeploymentFor(1)).toThrow(/no agents collection/);
  });
});
