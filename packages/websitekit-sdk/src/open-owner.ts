/**
 * `OpenOwner` — the owner of the escrow factory and both collections (image boards and bots) on a
 * chain where it is deployed (`openOwnerDeploymentFor`). Through it **anyone** may put a token on all
 * three lists of settlement tokens new boards may use (`allow`); nothing takes one off. Its owner's
 * other powers (the escrow policy, the image boards' implementation, a vault's reserve, handing the
 * three on) go through it too, and are not built here.
 *
 * Allowing a token says nothing about it: the protocol takes any ERC-20 with code. Whether it takes a
 * cut on each move, can be changed by its issuer, or is named like another token is for whoever
 * prices a board in it to find out before they do. A builder follows `writes.ts`: a request object
 * for viem, never a wallet of our own.
 */
import type { Abi, Address } from 'viem';

import openOwnerAbiJson from './abi/OpenOwner.json';
import type { CallRequest } from './writes';

export const OPEN_OWNER_ABI = openOwnerAbiJson as Abi;

/**
 * `allow(token)` on `openOwner`: new boards of every kind may be priced in `token`, for good, on each
 * of the three lists it still owns. Anyone may send it. A token already allowed changes nothing and
 * does not revert. The contract refuses an address with no code (`NotAContract`); the zero address,
 * which names the chain's own coin to a board, is refused here before anything is sent.
 */
export function buildAllowToken(openOwner: Address, token: Address): CallRequest<'allow', [Address]> {
  if (/^0x0{40}$/i.test(token)) {
    throw new Error('websitekit/open-owner: the zero address is no token. Boards settle in an ERC-20, never the chain’s own coin.');
  }
  return { address: openOwner, abi: OPEN_OWNER_ABI, functionName: 'allow', args: [token] };
}
