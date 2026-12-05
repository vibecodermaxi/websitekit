/**
 * Deploys `OpenOwner` and moves the three contracts that keep a list of settlement tokens under it:
 * the escrow factory, the image boards' collection and the agents' collection. From then on anyone
 * can allow a token on all three (`allow(token)`), and nothing takes one off.
 *
 *   testnet:  set -a; . ./.env; set +a
 *   mainnet:  set -a; . ./.env; . ./.env.mainnet; set +a; export DEPLOYER_KEY=…   (your terminal only)
 *   then:     OPEN_OWNER_STEP=deploy OPEN_OWNER_OWNER=0x… pnpm --filter @websitekit/sdk exec tsx scripts/deploy-open-owner.ts
 *   later:    OPEN_OWNER_STEP=move OPEN_OWNER=0x… OPEN_OWNER_OWNER=0x… pnpm --filter @websitekit/sdk exec tsx scripts/deploy-open-owner.ts
 *
 * **`OPEN_OWNER_STEP` is required, with no default: `deploy` or `move`.** On 4663 the two are apart on
 * purpose (`docs/website-token.md` §4.1 stage 1B step 10): the contract is deployed and verified, the
 * change is announced, and only then are the three moved under it, each with its own go-ahead. The
 * signer there owns all three, so a run that deployed and moved in one would hand them over the moment
 * the deploy landed. `deploy` sends the deploy alone; `move` deploys nothing.
 *
 * **`OPEN_OWNER_OWNER` is required, with no default**: it holds the powers kept (the escrow policy,
 * the image boards' implementation, escrow reserve, handing any of the three on). A deploy key that
 * silently becomes a standing privileged key is what happened to the escrow factory on 4663
 * (`ROBINHOOD_MAINNET_ESCROW` in `src/addresses.ts`).
 *
 * **`OPEN_OWNER=0x…` names the one already deployed**, required by `move` and refused by `deploy`: also
 * for a second `move` once a handover request has run out (48 hours), or after a target's owner
 * completed its handover by hand. Its three targets must be this chain's.
 *
 * **The move**: `requestHandovers` (open to anyone, sent by the signer), then
 * `completeOwnershipHandover` on every target the signer owns. A target owned by anyone else is
 * printed as the one call its owner must send within 48 hours.
 *
 * **Testnet also runs a smoke** once all three are moved: a fresh `TestToken`, allowed by the TAKER
 * key (a stranger to all of it) and read back on all three lists; then the stranger's
 * `setImplementation`, which must be refused. Not on mainnet, where an allowed token stays allowed.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { formatEther, parseAbi, type Abi, type Address, type Hex } from 'viem';

import { ESCROW_DEPLOYMENTS } from '../src/addresses';
import { AGENT_DEPLOYMENTS } from '../src/agents';
import { IMAGE_BOARD_DEPLOYMENTS } from '../src/image-boards';
import { activeChain, deployer as deployerAccount, deployerWallet, describeChain, publicClient, required, taker, takerWallet } from './lib/chain';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contractsOut = path.resolve(__dirname, '../../websitekit-contracts/out');

function artifact(solFile: string, name: string): { abi: Abi; bytecode: Hex } {
  const json = JSON.parse(readFileSync(path.join(contractsOut, solFile, `${name}.json`), 'utf-8'));
  return { abi: json.abi as Abi, bytecode: json.bytecode.object as Hex };
}

const openArt = artifact('OpenOwner.sol', 'OpenOwner');
const tokenArt = artifact('TestToken.sol', 'TestToken');

/** What the script reads and sends on each of the three: their shared list and solady's handover. */
const LIST_ABI = parseAbi([
  'function owner() view returns (address)',
  'function tokenAllowed(address token) view returns (bool)',
  'function completeOwnershipHandover(address pendingOwner) payable',
  'function ownershipHandoverExpiresAt(address pendingOwner) view returns (uint256)',
]);

const deployer = deployerAccount();
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const isAddress = (value: unknown): value is Address => typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value);

async function mined(label: string, hash: Hex) {
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  // A reverted send still resolves with a receipt; only `status` tells.
  if (receipt.status !== 'success') throw new Error(`${label} reverted (tx ${hash})`);
  console.log(`  ${label.padEnd(36)} gas ${receipt.gasUsed}  ${hash}`);
  return receipt;
}

const ownerOf = (address: Address) => publicClient.readContract({ address, abi: LIST_ABI, functionName: 'owner' });
const read = <T>(address: Address, functionName: string, args: readonly unknown[] = []) =>
  publicClient.readContract({ address, abi: openArt.abi, functionName, args } as never) as Promise<T>;

// ---------------------------------------------------------------------------
// What this chain has, and who holds it now
// ---------------------------------------------------------------------------

const escrowFactory = ESCROW_DEPLOYMENTS[activeChain.id]?.factory;
const imageBoards = IMAGE_BOARD_DEPLOYMENTS[activeChain.id]?.collection;
const agents = AGENT_DEPLOYMENTS[activeChain.id]?.collection;
if (!escrowFactory || !imageBoards || !agents) {
  throw new Error(`chain ${activeChain.id} needs all three recorded: escrow factory ${escrowFactory}, image boards ${imageBoards}, agents ${agents}`);
}
const targets = [
  { label: 'escrow factory', address: escrowFactory },
  { label: 'image boards', address: imageBoards },
  { label: 'agents', address: agents },
] as const;

const step = required('OPEN_OWNER_STEP');
if (step !== 'deploy' && step !== 'move') throw new Error(`OPEN_OWNER_STEP "${step}" is neither deploy nor move`);
const owner = required('OPEN_OWNER_OWNER');
if (!isAddress(owner)) throw new Error(`OPEN_OWNER_OWNER "${owner}" is not a 20-byte hex address`);
const reuse = process.env.OPEN_OWNER;
if (reuse !== undefined && !isAddress(reuse)) throw new Error(`OPEN_OWNER "${reuse}" is not a 20-byte hex address`);
if (step === 'deploy' && reuse !== undefined) throw new Error('OPEN_OWNER_STEP=deploy deploys a new one: leave OPEN_OWNER unset');
if (step === 'move' && reuse === undefined) throw new Error('OPEN_OWNER_STEP=move moves the three under one already deployed: set OPEN_OWNER');

const balance = await publicClient.getBalance({ address: deployer.address });
console.log(`\n${describeChain()}`);
console.log(`signer            ${deployer.address} — ${formatEther(balance)} ETH`);
console.log(`step              ${step === 'deploy' ? 'deploy only: nothing is moved' : 'move the three under it'}`);
console.log(`OpenOwner owner   ${owner} (escrow policy, implementation, reserve, handing on; handover only)`);
for (const t of targets) console.log(`${t.label.padEnd(17)} ${t.address}, owned by ${await ownerOf(t.address)}`);
console.log('');
if (balance === 0n) throw new Error('signer has no balance');

// ---------------------------------------------------------------------------
// Deploy (or reuse), then read every fixed value back
// ---------------------------------------------------------------------------

let open: Address;
if (reuse) {
  open = reuse;
  console.log(`reusing OpenOwner ${open}`);
} else {
  const hash = await deployerWallet().deployContract({ ...openArt, args: [owner, escrowFactory, imageBoards, agents] } as never);
  const receipt = await mined('deploy OpenOwner', hash);
  open = receipt.contractAddress!;
  console.log(`  OpenOwner at ${open}`);
}
const checks: Array<[string, string, string]> = [
  ['escrowFactory', await read<Address>(open, 'escrowFactory'), escrowFactory],
  ['imageBoards', await read<Address>(open, 'imageBoards'), imageBoards],
  ['agents', await read<Address>(open, 'agents'), agents],
  ['owner', await read<Address>(open, 'owner'), owner],
];
const wrong = checks.filter(([, got, want]) => !same(got, want));
if (wrong.length) throw new Error(`OpenOwner ${open} reads back wrong: ${wrong.map(([k, got, want]) => `${k} ${got}, expected ${want}`).join('; ')}`);
console.log('  read back: targets and owner match\n');

if (step === 'deploy') {
  console.log(`Deployed, and nothing moved: the three keep their owners.

Record in packages/websitekit-sdk/src/addresses.ts (OPEN_OWNER_DEPLOYMENTS):

  [${activeChain.id}]: { chainId: ${activeChain.id}, openOwner: '${open.toLowerCase()}', escrowFactory: '${escrowFactory.toLowerCase()}', imageBoards: '${imageBoards.toLowerCase()}', agents: '${agents.toLowerCase()}' },

Verify on Sourcify:

  cd packages/websitekit-contracts
  forge verify-contract ${open} src/OpenOwner.sol:OpenOwner --chain-id ${activeChain.id} --verifier sourcify \\
    --constructor-args $(cast abi-encode "constructor(address,address,address,address)" ${owner} ${escrowFactory} ${imageBoards} ${agents})

Then, with its own go-ahead: OPEN_OWNER_STEP=move OPEN_OWNER=${open} OPEN_OWNER_OWNER=${owner}
`);
  process.exit(0);
}

// ---------------------------------------------------------------------------
// The move
// ---------------------------------------------------------------------------

const owners = async () => Promise.all(targets.map(async (t) => ({ ...t, owner: await ownerOf(t.address) })));
if ((await owners()).some((t) => !same(t.owner, open))) {
  await mined('requestHandovers', await deployerWallet().writeContract({ address: open, abi: openArt.abi, functionName: 'requestHandovers', args: [] } as never));
}
const pending: string[] = [];
for (const t of await owners()) {
  if (same(t.owner, open)) continue;
  if (same(t.owner, deployer.address)) {
    await mined(`${t.label}: completeOwnershipHandover`, await deployerWallet().writeContract({ address: t.address, abi: LIST_ABI, functionName: 'completeOwnershipHandover', args: [open] }));
    continue;
  }
  const expires = await publicClient.readContract({ address: t.address, abi: LIST_ABI, functionName: 'ownershipHandoverExpiresAt', args: [open] });
  pending.push(`  ${t.label}: from ${t.owner}, before ${new Date(Number(expires) * 1000).toISOString()}\n    cast send ${t.address} "completeOwnershipHandover(address)" ${open}`);
}

const after = await owners();
console.log('');
for (const t of after) console.log(`${t.label.padEnd(17)} owned by ${t.owner}${same(t.owner, open) ? '  (OpenOwner)' : ''}`);
if (pending.length) {
  console.log(`\nNot moved yet. Each owner sends its call within 48 hours, then run again with OPEN_OWNER=${open}:\n${pending.join('\n')}`);
}

// ---------------------------------------------------------------------------
// Testnet smoke: a stranger allows a token, and cannot do anything else
// ---------------------------------------------------------------------------

const moved = after.every((t) => same(t.owner, open));
let smoke = 'not run';
if (moved && activeChain.testnet) {
  const stranger = taker();
  const strangerGas = await publicClient.getBalance({ address: stranger.address });
  if (strangerGas === 0n) throw new Error(`the taker ${stranger.address} has no gas for the smoke`);
  console.log(`\nsmoke, as ${stranger.address} (owns none of it)`);
  const tokenHash = await deployerWallet().deployContract({ ...tokenArt, args: ['Open Owner Smoke', 'OOS', 18] } as never);
  const token = (await mined('deploy TestToken', tokenHash)).contractAddress!;
  const before = await Promise.all(targets.map((t) => publicClient.readContract({ address: t.address, abi: LIST_ABI, functionName: 'tokenAllowed', args: [token] })));
  if (before.some(Boolean)) throw new Error(`a fresh token ${token} reads as allowed before allow`);
  await mined('allow (by the stranger)', await takerWallet().writeContract({ address: open, abi: openArt.abi, functionName: 'allow', args: [token] } as never));
  const allowed = await Promise.all(targets.map((t) => publicClient.readContract({ address: t.address, abi: LIST_ABI, functionName: 'tokenAllowed', args: [token] })));
  targets.forEach((t, i) => console.log(`  ${t.label.padEnd(17)} tokenAllowed ${allowed[i]}`));
  if (!allowed.every(Boolean)) throw new Error(`allow(${token}) did not reach all three lists`);

  let refused = false;
  try {
    await publicClient.simulateContract({ address: open, abi: openArt.abi, functionName: 'setImplementation', args: [token], account: stranger } as never);
  } catch {
    refused = true;
  }
  console.log(`  setImplementation by the stranger: ${refused ? 'refused' : 'ACCEPTED'}`);
  if (!refused) throw new Error("a stranger's setImplementation was not refused");
  smoke = `passed (token ${token})`;
}

console.log(`
smoke: ${smoke}

Record in packages/websitekit-sdk/src/addresses.ts (OPEN_OWNER_DEPLOYMENTS):

  [${activeChain.id}]: { chainId: ${activeChain.id}, openOwner: '${open.toLowerCase()}', escrowFactory: '${escrowFactory.toLowerCase()}', imageBoards: '${imageBoards.toLowerCase()}', agents: '${agents.toLowerCase()}' },

Verify on Sourcify:

  cd packages/websitekit-contracts
  forge verify-contract ${open} src/OpenOwner.sol:OpenOwner --chain-id ${activeChain.id} --verifier sourcify \\
    --constructor-args $(cast abi-encode "constructor(address,address,address,address)" ${owner} ${escrowFactory} ${imageBoards} ${agents})
`);
if (pending.length) process.exitCode = 2;
