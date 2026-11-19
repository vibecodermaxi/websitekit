/**
 * Deploys the agents collection (`docs/AGENT-SPEC.md`) onto a chain that already has a protocol
 * generation: one `AgentCollection`, whose constructor deploys the `AgentPayee` implementation every
 * bot's payee is cloned from. Each bot is then one token in it, with its lines on an ordinary
 * `SlotSite` the collection owns.
 *
 *   testnet:  set -a; . ./.env; set +a
 *   mainnet:  set -a; . ./.env; . ./.env.mainnet; set +a; export DEPLOYER_KEY=…   (your terminal only)
 *   then:     AGENT_COLLECTION_JSON=<file.json> pnpm --filter @websitekit/sdk exec tsx scripts/deploy-agents.ts
 *
 * **Everything the collection fixes for good comes from ONE JSON file**, refused unless it parses
 * and every field is right: a string in a shell variable is what put curly quotes into the first
 * image-board collection on 4663 (2026-10-22), unparseable for good. The file:
 *
 *     {
 *       "name": "…", "symbol": "…",                  the collection's ERC-721 name and symbol
 *       "owner": "0x…",                              allowToken only; ownership by handover only
 *       "linesBase": "https://<platform>/v1/lines/", each bot's lines: <base><site>/<id>
 *       "agentBase": "https://<platform>/v1/agents/", each bot's ERC-8004 file: <base><token>
 *       "imageBase": "https://<platform>/v1/agents/image/",  each bot token's picture: <base><token>
 *       "contract": { "name": "…", … }               ERC-7572, written as data:application/json
 *     }
 *
 * The three bases end with "/", and are https off a testnet. They are fixed for good: a bot's lines
 * point at `linesBase` from its creation, and a change of host breaks them.
 *
 * **What is read, not configured**: the factory (`WEBSITEKIT_FACTORY`); the protocol's 500 bps,
 * from the `SlotSite` implementation behind it (refused if anything else); the ERC-8004 registry,
 * from `ERC8004_IDENTITY_REGISTRIES` (refused on a chain without one); and the one settlement token
 * allowed, `SETTLEMENT_TOKENS` for this chain — USDG on mainnet, the test dollar on testnet.
 *
 * **Testnet also runs a smoke** — create a bot, sell a line, read the bot's metadata back as JSON,
 * sell the bot token (the transfer books what it earned to the seller), withdraw it, and fund the
 * bot. Not on mainnet, where a bot is a public artifact and a buy is real money.
 *
 * **Verify both contracts afterwards** (Sourcify; the commands are printed at the end), so every bot's
 * payee clone has a readable page.
 */
import { formatEther, formatUnits, keccak256, sha256, toHex, type Abi, type Address, type Hex } from 'viem';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildCreateAgent, ERC8004_IDENTITY_REGISTRIES } from '../src/agents';
import { SETTLEMENT_TOKENS } from '../src/settlement';
import { activeChain, deployer as deployerAccount, deployerWallet, describeChain, publicClient, required, taker } from './lib/chain';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const contractsOut = path.resolve(__dirname, '../../websitekit-contracts/out');

function artifact(solFile: string, name: string): { abi: Abi; bytecode: Hex } {
  const json = JSON.parse(readFileSync(path.join(contractsOut, solFile, `${name}.json`), 'utf-8'));
  return { abi: json.abi as Abi, bytecode: json.bytecode.object as Hex };
}

const siteArt = artifact('SlotSite.sol', 'SlotSite');
const slotFactoryArt = artifact('SlotFactory.sol', 'SlotFactory');
const collectionArt = artifact('AgentCollection.sol', 'AgentCollection');
const payeeArt = artifact('AgentPayee.sol', 'AgentPayee');
const usdArt = artifact('TestUSD.sol', 'TestUSD');

const deployer = deployerAccount();
const wallet = deployerWallet();

function isAddress(value: unknown): value is Address {
  return typeof value === 'string' && /^0x[0-9a-fA-F]{40}$/.test(value);
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

async function deploy(label: string, art: { abi: Abi; bytecode: Hex }, args: readonly unknown[]): Promise<Address> {
  const hash = await wallet.deployContract({ ...art, args } as never);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  // A reverted deploy still resolves with a receipt; only `status` tells.
  if (receipt.status !== 'success') throw new Error(`${label} deploy reverted (tx ${hash})`);
  console.log(`  ${label.padEnd(20)} ${receipt.contractAddress}  (gas ${receipt.gasUsed})`);
  return receipt.contractAddress!;
}

async function write(label: string, address: Address, abi: Abi, functionName: string, args: readonly unknown[], account = deployer) {
  const hash = await deployerWallet().writeContract({ address, abi, functionName, args, account } as never);
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== 'success') throw new Error(`${label} reverted (tx ${hash})`);
  return receipt;
}

function read<T>(address: Address, abi: Abi, functionName: string, args: readonly unknown[] = []): Promise<T> {
  return publicClient.readContract({ address, abi, functionName, args } as never) as Promise<T>;
}

// ---------------------------------------------------------------------------
// What is fixed for good, from one file
// ---------------------------------------------------------------------------

interface CollectionFile {
  name: string;
  symbol: string;
  owner: Address;
  linesBase: string;
  agentBase: string;
  imageBase: string;
  contract: Record<string, unknown>;
}

function collectionFrom(file: string): CollectionFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf-8'));
  } catch (error) {
    throw new Error(`AGENT_COLLECTION_JSON "${file}" is not readable JSON: ${(error as Error).message}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new Error(`AGENT_COLLECTION_JSON "${file}" is not a JSON object`);
  const row = parsed as Record<string, unknown>;
  const known = ['name', 'symbol', 'owner', 'linesBase', 'agentBase', 'imageBase', 'contract'];
  const unknown = Object.keys(row).filter((k) => !known.includes(k));
  if (unknown.length) throw new Error(`AGENT_COLLECTION_JSON has fields this script does not know: ${unknown.join(', ')}`);
  for (const field of ['name', 'symbol']) {
    if (typeof row[field] !== 'string' || !(row[field] as string).trim()) throw new Error(`AGENT_COLLECTION_JSON needs a non-empty "${field}"`);
  }
  if (!isAddress(row.owner)) throw new Error('AGENT_COLLECTION_JSON "owner" is not a 20-byte hex address');
  for (const field of ['linesBase', 'agentBase', 'imageBase']) {
    const base = row[field];
    if (typeof base !== 'string' || !base.endsWith('/')) throw new Error(`AGENT_COLLECTION_JSON "${field}" must be a string ending with "/"`);
    if (!base.startsWith('https://') && !(activeChain.testnet && base.startsWith('http://'))) {
      throw new Error(`AGENT_COLLECTION_JSON "${field}" "${base}" must be https off a testnet`);
    }
  }
  const contract = row.contract as { name?: unknown } | null;
  if (typeof contract !== 'object' || contract === null || Array.isArray(contract) || typeof contract.name !== 'string' || !contract.name.trim()) {
    throw new Error('AGENT_COLLECTION_JSON "contract" must be an object with a non-empty "name"');
  }
  return row as unknown as CollectionFile;
}

const file = collectionFrom(required('AGENT_COLLECTION_JSON'));
const contractURI = `data:application/json;utf8,${JSON.stringify(file.contract)}`;
const slotFactory = required('WEBSITEKIT_FACTORY') as Address;
if (!isAddress(slotFactory)) throw new Error(`WEBSITEKIT_FACTORY "${slotFactory}" is not a 20-byte hex address`);
const registry = ERC8004_IDENTITY_REGISTRIES[activeChain.id];
if (!registry) throw new Error(`no ERC-8004 Identity Registry is known on chain ${activeChain.id}`);
const settlement = SETTLEMENT_TOKENS[activeChain.id];
if (!settlement) throw new Error(`no settlement token is known on chain ${activeChain.id}`);
const token = settlement.address as Address;

const siteImplementation = await read<Address>(slotFactory, slotFactoryArt.abi, 'implementation');
const [protocolBps, protocolTreasury] = await Promise.all([
  read<bigint>(siteImplementation, siteArt.abi, 'protocolBps'),
  read<Address>(siteImplementation, siteArt.abi, 'protocolTreasury'),
]);
// The registry is a proxy we do not control: refuse an address with no code rather than a typo.
const registryCode = await publicClient.getCode({ address: registry });
if (!registryCode || registryCode === '0x') throw new Error(`the ERC-8004 registry ${registry} has no code on this chain`);
const decimals = await read<number>(token, usdArt.abi, 'decimals');

const balance = await publicClient.getBalance({ address: deployer.address });
console.log(`\n${describeChain()}`);
console.log(`deployer          ${deployer.address} — ${formatEther(balance)} ETH`);
console.log(`collection        "${file.name}" (${file.symbol})`);
console.log(`collection owner  ${file.owner} (allowToken only; handover only)`);
console.log(`lines             ${file.linesBase}<site>/<id>`);
console.log(`ERC-8004 files    ${file.agentBase}<token>, registered in ${registry}`);
console.log(`pictures          ${file.imageBase}<token>`);
console.log(`settles in        ${settlement.symbol} ${token} (${decimals} decimals)`);
// Whole, never cut: it is fixed for good, and a cut hid the curly quotes of 2026-10-22.
console.log(`collection meta   ${contractURI}`);
console.log(`protocol terms    ${protocolBps} bps to ${protocolTreasury}, read from SlotSite ${siteImplementation}\n`);
if (balance === 0n) throw new Error('deployer has no balance');
if (protocolBps !== 500n) throw new Error(`the protocol generation takes ${protocolBps} bps; bots were decided at 500`);
if (decimals !== 6) throw new Error(`${token} reports ${decimals} decimals, not 6`);

// ---------------------------------------------------------------------------
// Deploy, then read every fixed value back
// ---------------------------------------------------------------------------

const collection = await deploy('AgentCollection', collectionArt, [
  file.name,
  file.symbol,
  file.owner,
  slotFactory,
  registry,
  file.linesBase,
  file.agentBase,
  file.imageBase,
  contractURI,
  [token],
]);
const payeeImplementation = await read<Address>(collection, collectionArt.abi, 'payeeImplementation');
const checks: Array<[string, unknown, unknown]> = [
  ['name', await read<string>(collection, collectionArt.abi, 'name'), file.name],
  ['symbol', await read<string>(collection, collectionArt.abi, 'symbol'), file.symbol],
  ['owner', (await read<Address>(collection, collectionArt.abi, 'owner')).toLowerCase(), file.owner.toLowerCase()],
  ['linesBase', await read<string>(collection, collectionArt.abi, 'linesBase'), file.linesBase],
  ['agentBase', await read<string>(collection, collectionArt.abi, 'agentBase'), file.agentBase],
  ['imageBase', await read<string>(collection, collectionArt.abi, 'imageBase'), file.imageBase],
  ['contractURI', await read<string>(collection, collectionArt.abi, 'contractURI'), contractURI],
  ['slotFactory', (await read<Address>(collection, collectionArt.abi, 'slotFactory')).toLowerCase(), slotFactory.toLowerCase()],
  ['identityRegistry', (await read<Address>(collection, collectionArt.abi, 'identityRegistry')).toLowerCase(), registry.toLowerCase()],
  ['tokenAllowed', await read<boolean>(collection, collectionArt.abi, 'tokenAllowed', [token]), true],
  ['payee collection', (await read<Address>(payeeImplementation, payeeArt.abi, 'collection')).toLowerCase(), collection.toLowerCase()],
];
for (const [what, got, want] of checks) {
  if (got !== want) throw new Error(`read back ${what} as ${String(got)}, not ${String(want)}`);
}
// The metadata must parse: it is fixed for good.
JSON.parse(contractURI.slice('data:application/json;utf8,'.length));
console.log(`  read back            name, symbol, owner, the three bases, metadata, factory, registry, token, payee implementation ${payeeImplementation}`);

// ---------------------------------------------------------------------------
// Testnet smoke
// ---------------------------------------------------------------------------

if (activeChain.testnet) {
  const stranger = taker();
  const unit = (n: bigint) => n * 10n ** BigInt(decimals);
  const smokeSpec = sha256(toHex(`deploy smoke ${Date.now()}`));
  const create = buildCreateAgent({
    collection,
    creator: deployer.address,
    spec: smokeSpec,
    name: 'Deploy smoke "bot"',
    symbol: 'SMOKE',
    settlementToken: token,
    economics: { takeBps: 13_000n, payoutBps: 11_000n, reversionBps: 9_500n, maxReversionWeeks: 12n, cooldownSecs: 900n },
    rentals: { siteRentBps: 1_500n, maxRentalTerm: 1_209_600n, minRentBps: 25n },
    floorPolicy: { floorDeltaBps: 2_000n, floorChangeCooldown: 86_400n, maxAskBps: 40_000n },
    slots: { 'self.core': unit(5n) },
    royaltyBps: 500n,
  });
  const { result } = await publicClient.simulateContract({ ...create, account: deployer } as never);
  const [tokenId, site] = result as [bigint, Address];
  const created = await write('createAgentFor', collection, collectionArt.abi, 'createAgentFor', create.args);
  const agent = await read<{ site: Address; payee: Address; agentId: bigint; spec: Hex }>(collection, collectionArt.abi, 'agentOf', [tokenId]);
  if (!same(agent.site, site) || agent.spec !== smokeSpec) throw new Error('the smoke bot reads back another site or spec');
  const base = await read<string>(site, siteArt.abi, 'baseTokenURI');
  if (base !== `${file.linesBase}${site.toLowerCase()}/`) throw new Error(`the smoke bot's lines answer ${base}`);
  const meta = JSON.parse(Buffer.from((await read<string>(collection, collectionArt.abi, 'tokenURI', [tokenId])).split(',')[1]!, 'base64').toString('utf-8'));
  if (meta.name !== 'Deploy smoke "bot"') throw new Error(`the smoke bot's metadata names it ${String(meta.name)}`);
  console.log(`  smoke                bot ${tokenId}: lines ${site}, payee ${agent.payee}, ERC-8004 id ${agent.agentId}; metadata read back (gas ${created.gasUsed})`);

  // A stranger buys the one seat: the creator's cut waits on the site for the payee.
  const key = keccak256(toHex('self.core'));
  // Unsold, a seat costs its floor; `quote`'s second figure is what taking it would cost after.
  const [price] = await read<[bigint, bigint]>(site, siteArt.abi, 'quote', [key]);
  const terms = await read<Hex>(site, siteArt.abi, 'encumbranceHash', [key]);
  await write('mint', token, usdArt.abi, 'mint', [stranger.address, price]);
  await write('approve', token, usdArt.abi, 'approve', [site, price], stranger);
  await write('buy', site, siteArt.abi, 'buy', [key, price, terms, BigInt(Math.floor(Date.now() / 1000) + 3600)], stranger);
  const earned = await read<bigint>(site, siteArt.abi, 'treasuryBalance');
  if (earned === 0n) throw new Error('the smoke sale credited the bot nothing');

  // Selling the bot: the transfer books what it earned to the seller, before it moves.
  await write('transferFrom', collection, collectionArt.abi, 'transferFrom', [deployer.address, stranger.address, tokenId]);
  const owed = await read<bigint>(agent.payee, payeeArt.abi, 'pending', [token, deployer.address]);
  if (owed !== earned) throw new Error(`the seller is owed ${owed} on the payee, not the ${earned} the bot earned`);
  await write('withdrawFor', agent.payee, payeeArt.abi, 'withdrawFor', [token, deployer.address]);

  // Funding the bot pays the protocol treasury.
  const before = await read<bigint>(token, usdArt.abi, 'balanceOf', [protocolTreasury]);
  await write('mint', token, usdArt.abi, 'mint', [deployer.address, unit(1n)]);
  await write('approve', token, usdArt.abi, 'approve', [collection, unit(1n)]);
  await write('fund', collection, collectionArt.abi, 'fund', [tokenId, unit(1n)]);
  const funded = (await read<bigint>(token, usdArt.abi, 'balanceOf', [protocolTreasury])) - before;
  if (funded !== unit(1n)) throw new Error(`funding moved ${funded} to the protocol treasury, not ${unit(1n)}`);
  console.log(`  smoke money          a seat sold for ${formatUnits(price, decimals)}; the bot sold to ${stranger.address}, its seller credited ${formatUnits(owed, decimals)} and paid; funded ${formatUnits(funded, decimals)} to the protocol treasury`);
}

console.log(`
Deployed. Record in packages/websitekit-sdk/src/agents.ts (AGENT_DEPLOYMENTS):

  ${activeChain.id}: { chainId: ${activeChain.id}, collection: '${collection.toLowerCase()}', slotFactory: '${slotFactory.toLowerCase()}', identityRegistry: '${registry}' },

Verify both on Sourcify (Etherscan picks up its matches; on 4663 Blockscout refuses scripts):

  cd packages/websitekit-contracts
  forge verify-contract ${collection} src/AgentCollection.sol:AgentCollection --chain-id ${activeChain.id} --verifier sourcify \\
    --constructor-args $(cast abi-encode "constructor(string,string,address,address,address,string,string,string,string,address[])" ${shellQuote(file.name)} ${shellQuote(file.symbol)} ${file.owner} ${slotFactory} ${registry} ${shellQuote(file.linesBase)} ${shellQuote(file.agentBase)} ${shellQuote(file.imageBase)} ${shellQuote(contractURI)} "[${token}]")
  forge verify-contract ${payeeImplementation} src/AgentPayee.sol:AgentPayee --chain-id ${activeChain.id} --verifier sourcify \\
    --constructor-args $(cast abi-encode "constructor(address)" ${collection})
`);

/** One shell word, whatever the string holds — the metadata carries apostrophes. */
function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}
