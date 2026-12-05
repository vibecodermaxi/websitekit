/**
 * `buildAllowToken` (`open-owner.ts`): the call any app may send so new boards can be priced in a
 * token, encoded against `OpenOwner`'s own ABI, sent to the deployment's `OpenOwner`.
 */
import { describe, expect, it } from 'vitest';
import { decodeFunctionData, encodeFunctionData, toFunctionSelector, type Address } from 'viem';

import { OPEN_OWNER_DEPLOYMENTS, openOwnerDeploymentFor } from './addresses';
import { buildAllowToken, OPEN_OWNER_ABI } from './open-owner';

const TOKEN = '0x00000000000000000000000000000000000a11ce' as Address;

describe('allowing a token through OpenOwner', () => {
  it('is allow(address) on the OpenOwner it is given, carrying the token', () => {
    for (const deployment of Object.values(OPEN_OWNER_DEPLOYMENTS)) {
      const call = buildAllowToken(deployment.openOwner, TOKEN);
      expect(call.address).toBe(deployment.openOwner);
      const data = encodeFunctionData(call);
      expect(data.slice(0, 10)).toBe(toFunctionSelector('allow(address)'));
      const decoded = decodeFunctionData({ abi: OPEN_OWNER_ABI, data });
      expect(decoded.functionName).toBe('allow');
      expect((decoded.args as readonly string[]).map((a) => a.toLowerCase())).toEqual([TOKEN]);
    }
  });

  it('has a deployment to send it to on Robinhood Chain and its testnet, and none elsewhere', () => {
    expect(openOwnerDeploymentFor(4663)?.openOwner).toBe('0xb0a2af1e5e4d2dd0ebedc0e04b425e41f139fead');
    expect(openOwnerDeploymentFor(46630)?.openOwner).toBe('0x06ddbc8cc2e7a74d9cc6728ce7ab733822da5a82');
    expect(openOwnerDeploymentFor(1)).toBeUndefined();
  });

  it('refuses the zero address, which is no token', () => {
    expect(() => buildAllowToken(openOwnerDeploymentFor(46630)!.openOwner, `0x${'0'.repeat(40)}`)).toThrow(/no token/);
  });

  it('carries the contract’s own words for what it refuses and announces', () => {
    const names = OPEN_OWNER_ABI.map((item) => ('name' in item ? `${item.type}:${item.name}` : item.type));
    expect(names).toEqual(expect.arrayContaining(['function:allow', 'error:NotAContract', 'event:Allowed']));
  });
});
