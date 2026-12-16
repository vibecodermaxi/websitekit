/**
 * Deploy `BoardClaims` and the `Attestor` its claims key is read from, against this chain's Boards
 * collection, then read every fixed value back.
 *
 *   BOARD_CLAIMS_OWNER   who may rotate the key (the registry) and sweep stray money (the holder)
 *   BOARD_CLAIMS_SIGNER  the claims key's ADDRESS; its private key lives only with the server
 *
 * Order: the registry first, since `BoardClaims` holds its address immutably. Nothing else changes:
 * the collection needs no permission for a board to be created with `BoardClaims` as its seller.
 *
 *   set -a; . ./.env; set +a
 *   WEBSITEKIT_CHAIN_ID=46630 BOARD_CLAIMS_OWNER=0x… BOARD_CLAIMS_SIGNER=0x… npx tsx scripts/deploy-board-claims.ts
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatEther, type Abi, type Address, type Hex } from 'viem';

import { IMAGE_BOARD_DEPLOYMENTS } from '../src/image-boards';
import { activeChain, deployer as deployerAccount, deployerWallet, describeChain, publicClient, required } from './lib/chain';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contractsOut = path.resolve(__dirname, '../../websitekit-contracts/out');

function artifact(solFile: string, name: string): { abi: Abi; bytecode: Hex } {
  const json = JSON.parse(readFileSync(path.join(contractsOut, solFile, `${name}.json`), 'utf-8'));
  return { abi: json.abi as Abi, bytecode: json.bytecode.object as Hex };
}

const isAddress = (value: string): value is Address => /^0x[0-9a-fA-F]{40}$/.test(value);
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

const owner = required('BOARD_CLAIMS_OWNER');
const signer = required('BOARD_CLAIMS_SIGNER');
if (!isAddress(owner) || !isAddress(signer)) throw new Error('BOARD_CLAIMS_OWNER and BOARD_CLAIMS_SIGNER must be addresses');
const collection = IMAGE_BOARD_DEPLOYMENTS[activeChain.id]?.collection;
if (!collection) throw new Error(`no Boards collection is recorded for chain ${activeChain.id}`);

const deployer = deployerAccount();
const balance = await publicClient.getBalance({ address: deployer.address });
console.log(`\n${describeChain()}`);
console.log(`deployer          ${deployer.address} — ${formatEther(balance)} ETH`);
console.log(`collection        ${collection}`);
console.log(`owner             ${owner}`);
console.log(`claims key        ${signer}\n`);
if (balance === 0n) throw new Error('deployer has no balance');

async function deploy(label: string, art: { abi: Abi; bytecode: Hex }, args: readonly unknown[]): Promise<Address> {
  const hash = await deployerWallet().deployContract({ ...art, args } as never);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  // A reverted send still resolves with a receipt; only `status` tells.
  if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error(`${label} failed (tx ${hash})`);
  console.log(`  ${label.padEnd(14)} ${receipt.contractAddress}  gas ${receipt.gasUsed}  ${hash}`);
  return receipt.contractAddress;
}

const attestorArt = artifact('Attestor.sol', 'Attestor');
const claimsArt = artifact('BoardClaims.sol', 'BoardClaims');
const registry = await deploy('Attestor', attestorArt, [owner, signer]);
const claims = await deploy('BoardClaims', claimsArt, [owner, collection, registry]);

const read = (address: Address, abi: Abi, functionName: string) =>
  publicClient.readContract({ address, abi, functionName } as never) as Promise<string>;
const checks: Array<[string, string, string]> = [
  ['registry key', await read(registry, attestorArt.abi, 'attestor'), signer],
  ['registry owner', await read(registry, attestorArt.abi, 'owner'), owner],
  ['claims owner', await read(claims, claimsArt.abi, 'owner'), owner],
  ['claims collection', await read(claims, claimsArt.abi, 'collection'), collection],
  ['claims keys', await read(claims, claimsArt.abi, 'keys'), registry],
];
const wrong = checks.filter(([, got, want]) => !same(got, want));
for (const [label, got, want] of checks) console.log(`  ${same(got, want) ? 'ok ' : 'BAD'} ${label.padEnd(18)} ${got}${same(got, want) ? '' : ` (want ${want})`}`);
if (wrong.length) throw new Error('a deployed value is not what was asked for: do not record these addresses');
console.log(`\nRecord on chain ${activeChain.id}: claims ${claims}, registry ${registry}.`);
