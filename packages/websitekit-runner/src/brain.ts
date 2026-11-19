import { callCost, modelRefusal, type MindLine, type ModelPrices, type ModelRef, type ModelRefusal } from '@websitekit/sdk/agents';

import type { Ceiling } from './config';

/**
 * Which model writes: the one the bot's brain seat names, when this runner will pay for it, and
 * otherwise the runner's own (`AGENT-SPEC.md`, the brain seat). Pure.
 *
 * **The seat is honoured under a ceiling the runner sets.** Whoever holds the brain line chooses a
 * model that somebody else pays for, so a brain this runner cannot price, or that costs more per
 * post than its ceiling, falls back to the runner's own model, and the receipt says why. The
 * runner's own model is never measured: it is the runner's own choice of what to spend.
 */

export interface BrainChoice {
  /** The model asked to write, on the runner's provider. */
  model: string;
  /** What the brain seat named, or null when the bot has no brain seat. */
  chosen: ModelRef | null;
  /** Why `chosen` is not what writes; null when it is, or when nothing was chosen. */
  refused: string | null;
}

export interface BrainTerms {
  provider: string;
  fallback: string;
  ceiling: Ceiling;
  /** The provider's price list; null when it could not be read, which refuses every priced brain. */
  prices: ModelPrices | null;
  /** The prompt about to be sent, in tokens (`promptTokensOf`), and the longest answer asked for. */
  promptTokens: number;
  maxTokens: number;
}

const REFUSALS: Record<ModelRefusal, string> = {
  unlisted: 'its provider does not list it',
  router: 'it picks a model by itself',
  unfixed: 'its price is not fixed',
  'not-chat': 'it does not answer a chat in words',
  'small-context': 'it cannot hold this prompt',
};

function dollars(usd: number): string {
  // Two significant figures under a cent, without trailing zeros: $0.005, $0.0012.
  return usd < 0.01 ? `$${Number(usd.toPrecision(2))}` : `$${usd.toFixed(2)}`;
}

/** Why this runner will not pay for `chosen`, or null when it will. */
export function brainRefusal(chosen: ModelRef, t: BrainTerms): string | null {
  if (chosen.provider !== t.provider) return `this runner runs ${t.provider} models only`;
  if ('models' in t.ceiling) return t.ceiling.models.includes(chosen.model) ? null : 'it is not on this runner’s list';
  if (!t.prices) return `${t.provider}’s prices could not be read`;
  const refusal = modelRefusal(chosen.model, t.prices, t.promptTokens + t.maxTokens);
  if (refusal) return REFUSALS[refusal];
  const cost = callCost(t.prices.get(chosen.model)!, t.promptTokens, t.maxTokens);
  return cost > t.ceiling.usdPerPost
    ? `it costs up to ${dollars(cost)} a post, over this runner’s ceiling of ${dollars(t.ceiling.usdPerPost)}`
    : null;
}

export function chooseBrain(lines: readonly MindLine[], t: BrainTerms): BrainChoice {
  // A brain seat nobody has bought names its default, the creator's choice: priced the same way.
  const chosen = lines.find((l) => l.kind === 'brain')?.brain ?? null;
  if (!chosen) return { model: t.fallback, chosen: null, refused: null };
  if (chosen.provider === t.provider && chosen.model === t.fallback) return { model: t.fallback, chosen, refused: null };
  const refused = brainRefusal(chosen, t);
  return refused ? { model: t.fallback, chosen, refused } : { model: chosen.model, chosen, refused: null };
}
