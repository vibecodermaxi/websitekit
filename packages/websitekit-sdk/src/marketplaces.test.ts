/**
 * The stale-listing warning's read (`marketplaces.ts`): which marketplace operators a holder has let
 * move their pieces of a board.
 */
import { describe, expect, it } from 'vitest';
import { getAddress, type Address, type PublicClient } from 'viem';

import {
  marketplaceOperatorsFor,
  OPENSEA_CONDUIT,
  readMarketplaceApprovals,
  SEAPORT_ADDRESSES,
  SEAPORT_CONDUITS,
} from './marketplaces';

const BOARD = '0x00000000000000000000000000000000000b0a2d' as Address;
const HOLDER = '0x0000000000000000000000000000000000001001' as Address;
const STRANGER = '0x0000000000000000000000000000000000002002' as Address;
const ROBINHOOD_OPENSEA = '0x963F00d3ff000064fFCbA824b800c0000000C300' as Address;

/**
 * A client answering from a table: `forAll` holds `holder:operator` pairs approved for all, `single`
 * the one approved address per token, `missing` tokens that revert as OpenZeppelin's do, `down` makes
 * every read fail as an outage does.
 */
function fakeClient(state: { forAll?: string[]; single?: Record<string, Address>; missing?: bigint[]; down?: boolean; singleDown?: boolean }) {
  const calls: string[] = [];
  const client = {
    readContract: async ({ functionName, args }: { functionName: string; args: readonly unknown[] }) => {
      calls.push(functionName);
      if (state.down) throw new Error('fetch failed');
      if (functionName === 'isApprovedForAll') {
        const [holder, operator] = args as [Address, Address];
        return (state.forAll ?? []).includes(`${holder.toLowerCase()}:${operator.toLowerCase()}`);
      }
      const [tokenId] = args as [bigint];
      if (state.singleDown) throw new Error('fetch failed');
      if (state.missing?.includes(tokenId)) throw new Error('The contract function "getApproved" reverted.');
      return state.single?.[tokenId.toString()] ?? '0x0000000000000000000000000000000000000000';
    },
  };
  return { client: client as unknown as PublicClient, calls };
}

const pair = (holder: Address, operator: Address) => `${holder.toLowerCase()}:${operator.toLowerCase()}`;

describe('the marketplace operators', () => {
  it('are written as checksummed addresses, once each', () => {
    for (const chainId of [4663, 46630, 8453]) {
      const operators = marketplaceOperatorsFor(chainId);
      for (const operator of operators) expect(getAddress(operator)).toBe(operator);
      expect(new Set(operators.map((o) => o.toLowerCase())).size).toBe(operators.length);
    }
  });

  it('are Seaport and OpenSea’s usual conduit everywhere, and Robinhood Chain’s own conduits there alone', () => {
    expect(marketplaceOperatorsFor(8453)).toEqual([...SEAPORT_ADDRESSES, OPENSEA_CONDUIT]);
    expect(marketplaceOperatorsFor(46630)).toEqual([...SEAPORT_ADDRESSES, OPENSEA_CONDUIT]);
    expect(marketplaceOperatorsFor(4663)).toContain(ROBINHOOD_OPENSEA);
    expect(marketplaceOperatorsFor(4663)).toHaveLength(SEAPORT_ADDRESSES.length + 1 + SEAPORT_CONDUITS[4663]!.length);
  });
});

describe('reading a holder’s marketplace approvals', () => {
  it('finds a conduit the holder approved for all their pieces', async () => {
    const { client } = fakeClient({ forAll: [pair(HOLDER, ROBINHOOD_OPENSEA)] });
    expect(await readMarketplaceApprovals(client, { contract: BOARD, holder: HOLDER, chainId: 4663 })).toEqual([ROBINHOOD_OPENSEA]);
  });

  it('finds nothing for a chain where that conduit is not a marketplace’s, or for another holder', async () => {
    const { client } = fakeClient({ forAll: [pair(HOLDER, ROBINHOOD_OPENSEA)] });
    expect(await readMarketplaceApprovals(client, { contract: BOARD, holder: HOLDER, chainId: 46630 })).toEqual([]);
    expect(await readMarketplaceApprovals(client, { contract: BOARD, holder: STRANGER, chainId: 4663 })).toEqual([]);
  });

  it('ignores an approval for all given to anything but a marketplace', async () => {
    const { client } = fakeClient({ forAll: [pair(HOLDER, STRANGER)] });
    expect(await readMarketplaceApprovals(client, { contract: BOARD, holder: HOLDER, chainId: 4663 })).toEqual([]);
  });

  it('finds Seaport approved for the one piece, and nothing approved for it to anyone else', async () => {
    const { client } = fakeClient({ single: { '7': SEAPORT_ADDRESSES[0]!, '8': STRANGER } });
    expect(await readMarketplaceApprovals(client, { contract: BOARD, holder: HOLDER, chainId: 4663, tokenId: 7n })).toEqual([SEAPORT_ADDRESSES[0]]);
    expect(await readMarketplaceApprovals(client, { contract: BOARD, holder: HOLDER, chainId: 4663, tokenId: 8n })).toEqual([]);
  });

  it('names an operator approved both ways once', async () => {
    const { client } = fakeClient({ forAll: [pair(HOLDER, SEAPORT_ADDRESSES[0]!)], single: { '7': SEAPORT_ADDRESSES[0]! } });
    expect(await readMarketplaceApprovals(client, { contract: BOARD, holder: HOLDER, chainId: 4663, tokenId: 7n })).toEqual([SEAPORT_ADDRESSES[0]]);
  });

  it('reads the single approval only when asked for a piece', async () => {
    const { client, calls } = fakeClient({});
    await readMarketplaceApprovals(client, { contract: BOARD, holder: HOLDER, chainId: 4663 });
    expect(calls).not.toContain('getApproved');
  });

  it('takes a piece that was never minted as approved to nobody', async () => {
    const { client } = fakeClient({ forAll: [pair(HOLDER, OPENSEA_CONDUIT)], missing: [9n] });
    expect(await readMarketplaceApprovals(client, { contract: BOARD, holder: HOLDER, chainId: 4663, tokenId: 9n })).toEqual([OPENSEA_CONDUIT]);
  });

  it('throws on an outage, never answering that nothing is approved', async () => {
    const { client } = fakeClient({ down: true });
    await expect(readMarketplaceApprovals(client, { contract: BOARD, holder: HOLDER, chainId: 4663, tokenId: 7n })).rejects.toThrow('fetch failed');
    // An outage on the one piece's read alone is an outage too, never a piece minted to nobody.
    const { client: half } = fakeClient({ singleDown: true });
    await expect(readMarketplaceApprovals(half, { contract: BOARD, holder: HOLDER, chainId: 4663, tokenId: 7n })).rejects.toThrow('fetch failed');
  });
});
