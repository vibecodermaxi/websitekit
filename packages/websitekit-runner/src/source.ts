import { createPublicClient, http, sha256, type Address, type Hex, type PublicClient } from 'viem';
import { chainFor, contentHashToCid, deploymentFor } from '@websitekit/sdk';
import {
  agentDeploymentFor,
  agentMindAt,
  bytesByCid,
  loadSpec,
  readAgent,
  readTokenOfSite,
  specCid,
  type BotSpec,
  type Mind,
} from '@websitekit/sdk/agents';

/**
 * A bot read from the chain and IPFS alone, the way any runner reads one: its token in the Agents
 * collection, its spec by the digest the collection records, and its mind at a block. Nothing from
 * any site, so a runner keeps working whatever a site does.
 */

export interface BotRef {
  chain: number;
  token: bigint | null;
  site: Address | null;
  collection: Address | null;
}

export interface MindRead {
  mind: Mind;
  section: string;
  mindHash: Hex;
}

export interface BotSource {
  chain: number;
  collection: Address;
  token: bigint;
  site: Address;
  spec: BotSpec;
  specCid: string;
  /** The mind at `block`, or at the head when absent. */
  read(block?: bigint): Promise<MindRead>;
}

/**
 * An IPFS fetch that returns bytes only when they hash to the address asked for, from the first
 * gateway that serves them so. A gateway is never trusted: a wrong byte is the next gateway's turn.
 */
export function ipfsFetcher(gateways: readonly string[], fetchImpl: typeof fetch = fetch): (cid: string) => Promise<Uint8Array | null> {
  return async (cid) => {
    for (const gateway of gateways) {
      try {
        const response = await fetchImpl(`${gateway.replace(/\/*$/, '/')}${cid}`, {
          headers: { accept: 'application/octet-stream, */*' },
          signal: AbortSignal.timeout(20_000),
        });
        if (!response.ok) continue;
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (contentHashToCid(sha256(bytes)) === cid) return bytes;
      } catch {
        // The next gateway.
      }
    }
    return null;
  };
}

export function clientFor(chain: number, rpc: string | null): PublicClient {
  const known = chainFor(chain);
  return createPublicClient({ transport: http(rpc ?? known.rpcUrl, { retryCount: 2 }) }) as PublicClient;
}

export async function openBot(
  ref: BotRef,
  o: { client: PublicClient; fetchCid: (cid: string) => Promise<Uint8Array | null> },
): Promise<BotSource> {
  const collection = ref.collection ?? agentDeploymentFor(ref.chain).collection;
  const reader = deploymentFor(ref.chain).reader;
  if (!reader) throw new Error(`no slot reader is deployed on chain ${ref.chain}`);
  const token = ref.token ?? (await readTokenOfSite(o.client, collection, ref.site!));
  if (token === 0n) throw new Error(`${ref.site} is no bot of the collection ${collection}`);
  const agent = await readAgent(o.client, collection, token);
  if (ref.site && agent.site.toLowerCase() !== ref.site.toLowerCase()) throw new Error(`token ${token} is not the bot at ${ref.site}`);
  const spec = await loadSpec(agent.spec, o.fetchCid);
  if (!spec) throw new Error(`the spec at ${specCid(agent.spec)} could not be fetched from IPFS`);
  const bytes = bytesByCid(o.fetchCid);
  return {
    chain: ref.chain,
    collection,
    token,
    site: agent.site,
    spec,
    specCid: specCid(agent.spec),
    async read(block) {
      const read = await agentMindAt(o.client, { collection, tokenId: token, ref: { site: agent.site, reader } }, spec, o.fetchCid, bytes, block);
      return { mind: read.mind, section: read.section, mindHash: read.mindHash };
    },
  };
}
