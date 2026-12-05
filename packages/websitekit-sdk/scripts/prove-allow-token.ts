/**
 * Proves `buildAllowToken` on a testnet: a key that owns nothing (`TAKER_KEY`) allows a token through
 * the chain's `OpenOwner`, and the escrow factory and both collections read it back as allowed. The
 * token is a new `TestToken` (`DEPLOYER_KEY` deploys it), or `TOKEN=0x…` one already deployed that no
 * list has yet. Testnet only: an allowed token stays allowed.
 *
 *   set -a; . ./.env; set +a; npx tsx packages/websitekit-sdk/scripts/prove-allow-token.ts
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseAbi, type Abi, type Address, type Hex } from 'viem';

import { openOwnerDeploymentFor } from '../src/addresses';
import { buildAllowToken } from '../src/open-owner';
import { activeChain, deployer, deployerWallet, describeChain, publicClient, taker, takerWallet } from './lib/chain';

if (!activeChain.testnet) throw new Error('testnet only: an allowed token stays allowed');
const open = openOwnerDeploymentFor(activeChain.id);
if (!open) throw new Error(`no OpenOwner on ${describeChain()}`);

const LIST = parseAbi(['function tokenAllowed(address) view returns (bool)', 'function owner() view returns (address)']);
let failures = 0;
const check = (what: string, ok: boolean) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures += 1;
};

async function freshToken(): Promise<Address> {
  if (process.env.TOKEN) return process.env.TOKEN.toLowerCase() as Address;
  const out = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../websitekit-contracts/out');
  const json = JSON.parse(readFileSync(path.join(out, 'TestToken.sol', 'TestToken.json'), 'utf-8'));
  const hash = await deployerWallet().deployContract({ abi: json.abi as Abi, bytecode: json.bytecode.object as Hex, args: ['Allow proof', 'ALLOW', 6], account: deployer(), chain: activeChain });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error(`TestToken deploy REVERTED: ${hash}`);
  return receipt.contractAddress.toLowerCase() as Address;
}

const lists = [
  ['escrow factory', open.escrowFactory],
  ['image boards', open.imageBoards],
  ['agents', open.agents],
] as const;
const token = await freshToken();
console.log(`${describeChain()}: OpenOwner ${open.openOwner}, token ${token}, sent by ${taker().address}`);

for (const [name, list] of lists) {
  const owner = await publicClient.readContract({ address: list, abi: LIST, functionName: 'owner' });
  check(`the ${name} is OpenOwner's, not the sender's`, owner.toLowerCase() === open.openOwner.toLowerCase() && owner.toLowerCase() !== taker().address.toLowerCase());
  check(`…and does not allow the token yet`, !(await publicClient.readContract({ address: list, abi: LIST, functionName: 'tokenAllowed', args: [token] })));
}

const call = buildAllowToken(open.openOwner, token);
const gas = await publicClient.estimateContractGas({ ...call, account: taker() });
const hash = await takerWallet().writeContract({ ...call, account: taker(), chain: activeChain, gas: (gas * 12n) / 10n } as never);
const receipt = await publicClient.waitForTransactionReceipt({ hash });
check(`allow, built by the SDK and sent by a key that owns nothing: mined (${hash})`, receipt.status === 'success');

for (const [name, list] of lists) {
  check(`the ${name} allows it now`, await publicClient.readContract({ address: list, abi: LIST, functionName: 'tokenAllowed', args: [token] }));
}
const again = await publicClient.estimateContractGas({ ...call, account: taker() }).then(
  () => true,
  () => false,
);
check('allowing it again changes nothing and does not revert', again);

console.log(failures === 0 ? '\nall passed' : `\n${failures} failed`);
process.exit(failures === 0 ? 0 : 1);
