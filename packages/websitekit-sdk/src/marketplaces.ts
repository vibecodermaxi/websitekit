/**
 * Whether a holder has let a marketplace trade their pieces of a board — the stale-listing warning
 * (spec §11.3).
 *
 * A marketplace listing is a signed order kept off chain, valid for as long as the holder's approval
 * of the marketplace lasts. Our pieces can change hands without the holder selling them, so an order
 * can outlive the holder's intent:
 *
 *   - **A page space or a bot's line** is taken by a buyer at its takeover price. The holder's order
 *     cannot be filled while someone else owns the piece, and becomes fillable again, at its old
 *     price, the moment the piece comes back to them.
 *   - **A picture board's block** loses squares to a take without moving its token at all, so the
 *     order stays fillable the whole time: whoever fills it pays the old price for the squares left,
 *     possibly none.
 *
 * Neither the order nor its price is on chain, so the order itself cannot be read here. What can be
 * read is the approval that makes any order fillable: `isApprovedForAll(holder, operator)` for every
 * operator a marketplace fills through, and `getApproved(tokenId)` for one piece. An approval found
 * here means *a listing may exist*; none means no listing on a marketplace we know of can be filled.
 *
 * Seaport, which OpenSea and most marketplaces on these chains fill through, takes its approval either
 * on itself or on a conduit opened to it. Conduits are made by anyone, so the list per chain is the
 * conduits found open to Seaport when it was written: re-read the conduit controller's `NewConduit`
 * logs and `getChannelStatus` to extend it.
 */
import type { Address, PublicClient } from 'viem';

/** Seaport 1.6 and 1.5, at the same address on every chain they are deployed on. */
export const SEAPORT_ADDRESSES: readonly Address[] = [
  '0x0000000000000068F116a894984e2DB1123eB395',
  '0x00000000000000ADc04C56Bf30aC9d3c0aAF14dC',
];

/** OpenSea's conduit where it is deployed at its usual address (not on Robinhood Chain, 2026-12-12). */
export const OPENSEA_CONDUIT: Address = '0x1E0049783F008A0085193E00003D00cd54003c71';

/**
 * Conduits open to Seaport, per chain, beyond `OPENSEA_CONDUIT`. Robinhood Chain's were read from its
 * conduit controller on 2026-12-12: nine of the ten conduits made there have a channel to Seaport 1.6,
 * the first of them OpenSea's. Robinhood Chain testnet's could not be listed (its endpoint refused the
 * log read); Seaport 1.6 is deployed there.
 */
export const SEAPORT_CONDUITS: Readonly<Record<number, readonly Address[]>> = {
  4663: [
    '0x963F00d3ff000064fFCbA824b800c0000000C300',
    '0xA8eBB42940fd93C944785Fab49EB7Db2E29a9EF3',
    '0x44e5CD5495944fe1e99a74D0D642a90565e7c03e',
    '0x7C9239C46C9646f37EFb2e9189b62876c39b0d32',
    '0xE55006C2EdddCB81dFC5863746ABDd534836c846',
    '0xD6f8F6A4264540aB9C56ac278ea461013e2C0099',
    '0x76E50012241fC989a5bdAB83edEA144b710CE61a',
    '0xe66153Df1Bb4442768A11E1e54302fe0542C37E5',
    '0xbc6c6c62AA36E536DA89ae50A24ae3F114b856dB',
  ],
};

/** Every operator a marketplace on `chainId` is known to fill orders through. */
export function marketplaceOperatorsFor(chainId: number): readonly Address[] {
  return [...SEAPORT_ADDRESSES, OPENSEA_CONDUIT, ...(SEAPORT_CONDUITS[chainId] ?? [])];
}

/** The two ERC-721 reads this needs, which `SlotSite` and an image board both answer. */
const APPROVAL_ABI = [
  {
    type: 'function',
    name: 'isApprovedForAll',
    stateMutability: 'view',
    inputs: [{ name: 'owner', type: 'address' }, { name: 'operator', type: 'address' }],
    outputs: [{ type: 'bool' }],
  },
  {
    type: 'function',
    name: 'getApproved',
    stateMutability: 'view',
    inputs: [{ name: 'tokenId', type: 'uint256' }],
    outputs: [{ type: 'address' }],
  },
] as const;

export interface MarketplaceApprovalQuery {
  /** The board's contract: a `SlotSite` (page, bot or repo board) or an image board. */
  contract: Address;
  /** Whose approvals to read: the piece's holder, or a holder it was taken from. */
  holder: Address;
  /** Picks the chain's operators (`marketplaceOperatorsFor`). */
  chainId: number;
  /**
   * The piece's token, to read its single approval too (`slotTokenId(key)` on a site, a block's id on
   * an image board). Leave it out to read the holder's approvals for the whole board alone.
   */
  tokenId?: bigint;
}

/**
 * The marketplace operators `holder` has let move their pieces of `contract`: every one approved for
 * all of them, and the one approved for `tokenId`, if it is a marketplace's. Empty means no listing on
 * a marketplace we know of can be filled. A failed read throws; whether to warn without an answer is
 * the caller's call.
 *
 * One call per operator, in parallel: a client with `batch.multicall` sends them as one.
 */
export async function readMarketplaceApprovals(client: PublicClient, query: MarketplaceApprovalQuery): Promise<Address[]> {
  const operators = marketplaceOperatorsFor(query.chainId);
  const [forAll, single] = await Promise.all([
    Promise.all(
      operators.map((operator) =>
        client.readContract({ address: query.contract, abi: APPROVAL_ABI, functionName: 'isApprovedForAll', args: [query.holder, operator] }),
      ),
    ),
    query.tokenId === undefined ? Promise.resolve(null) : readApproved(client, query.contract, query.tokenId),
  ]);
  const found = operators.filter((_, i) => forAll[i]);
  if (single) {
    const one = operators.find((o) => o.toLowerCase() === single.toLowerCase());
    if (one && !found.includes(one)) found.push(one);
  }
  return found;
}

/**
 * `getApproved(tokenId)`, or null for a token that does not exist: OpenZeppelin's ERC-721 reverts
 * `ERC721NonexistentToken` there, and a page space nobody has bought was never minted.
 */
async function readApproved(client: PublicClient, contract: Address, tokenId: bigint): Promise<Address | null> {
  try {
    return await client.readContract({ address: contract, abi: APPROVAL_ABI, functionName: 'getApproved', args: [tokenId] });
  } catch (error) {
    if (error instanceof Error && /NonexistentToken|reverted/i.test(error.message)) return null;
    throw error;
  }
}
