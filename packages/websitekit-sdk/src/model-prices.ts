/**
 * What a model costs, read from a provider's own public list, and which models a runner can price at
 * all. Pure but for the list's address. One implementation for every runner: a bot's brain seat lets
 * its holder spend whoever runs it's money, so every runner needs a ceiling, and a ceiling is only as
 * good as the price it is measured with (`AGENT-SPEC.md`, the brain seat).
 */

/** Each provider's public model list. Neither needs a key. */
export const MODEL_LISTS = {
  openrouter: 'https://openrouter.ai/api/v1/models',
  venice: 'https://api.venice.ai/api/v1/models?type=text',
} as const;

export type PricedProvider = keyof typeof MODEL_LISTS;

export interface ModelPrice {
  id: string;
  /** The provider's display name, or the id when it has none. */
  name: string;
  /** USD per token. */
  promptPrice: number;
  completionPrice: number;
  contextLength: number;
  /**
   * It answers at the chat endpoint, in text and nothing else. OpenRouter's `:batch` variants are
   * served only at `/api/v1/batches`; music, image and audio models write more than text (Lyria lists
   * $0 a token and is priced per clip).
   */
  writesChat: boolean;
}

export type ModelPrices = Map<string, ModelPrice>;

/** The chat endpoint, as OpenRouter's list names it in a model's `endpoints`. */
const CHAT_ENDPOINT = '/api/v1/chat/completions';

/** OpenRouter's list, as the fields read here. A row without both prices is left out. */
export function parseOpenRouterModels(payload: unknown): ModelPrices {
  const out: ModelPrices = new Map();
  const data = (payload as { data?: unknown })?.data;
  if (!Array.isArray(data)) return out;
  for (const row of data as Array<Record<string, any>>) {
    const id = typeof row.id === 'string' ? row.id : null;
    const prompt = Number(row.pricing?.prompt);
    const completion = Number(row.pricing?.completion);
    if (!id || !Number.isFinite(prompt) || !Number.isFinite(completion)) continue;
    const outputs = row.architecture?.output_modalities;
    const endpoints = row.endpoints;
    out.set(id, {
      id,
      name: typeof row.name === 'string' && row.name.trim() ? row.name.trim() : id,
      promptPrice: prompt,
      completionPrice: completion,
      contextLength: Number(row.context_length) || 0,
      writesChat:
        (Array.isArray(outputs) ? outputs.length === 1 && outputs[0] === 'text' : true) &&
        (Array.isArray(endpoints) ? endpoints.includes(CHAT_ENDPOINT) : true),
    });
  }
  return out;
}

/**
 * Venice's list, as the fields read here. Prices are USD per million tokens; the `extended` price
 * starts past 200,000 tokens of context, far above a post, so the base price is the one a post pays.
 * A model Venice marks offline is listed but does not answer.
 */
export function parseVeniceModels(payload: unknown): ModelPrices {
  const out: ModelPrices = new Map();
  const data = (payload as { data?: unknown })?.data;
  if (!Array.isArray(data)) return out;
  for (const row of data as Array<Record<string, any>>) {
    const id = typeof row.id === 'string' ? row.id : null;
    const spec = row.model_spec ?? {};
    const prompt = Number(spec.pricing?.input?.usd);
    const completion = Number(spec.pricing?.output?.usd);
    if (!id || !Number.isFinite(prompt) || !Number.isFinite(completion)) continue;
    out.set(id, {
      id,
      name: typeof spec.name === 'string' && spec.name.trim() ? spec.name.trim() : id,
      promptPrice: prompt / 1_000_000,
      completionPrice: completion / 1_000_000,
      contextLength: Number(row.context_length) || Number(spec.availableContextTokens) || 0,
      writesChat: row.type === 'text' && spec.offline !== true,
    });
  }
  return out;
}

export const PRICE_PARSERS: Record<PricedProvider, (payload: unknown) => ModelPrices> = {
  openrouter: parseOpenRouterModels,
  venice: parseVeniceModels,
};

/** A prompt's tokens from its length: three characters a token, generous for English (four is typical), so a ceiling is never low. */
export function promptTokensOf(chars: number): number {
  return Math.ceil(chars / 3);
}

/** What a call costs on this model, in USD. */
export function callCost(model: Pick<ModelPrice, 'promptPrice' | 'completionPrice'>, promptTokens: number, completionTokens: number): number {
  return promptTokens * model.promptPrice + completionTokens * model.completionPrice;
}

/**
 * Why a model cannot be priced or cannot write, before any ceiling is asked; null when it can.
 *
 * - `unlisted`: the provider's list does not name it.
 * - `router`: OpenRouter's own routers (`openrouter/…`) pick a model themselves, so what runs is not
 *   what was chosen; some are listed as free (`openrouter/free`), so price alone does not catch them.
 * - `unfixed`: a negative price, which the lists use for a router priced at nothing known in advance.
 * - `not-chat`: it does not answer a chat in text.
 * - `small-context`: it cannot hold `minContext` tokens.
 */
export type ModelRefusal = 'unlisted' | 'router' | 'unfixed' | 'not-chat' | 'small-context';

export function modelRefusal(id: string, prices: ModelPrices, minContext: number): ModelRefusal | null {
  const model = prices.get(id);
  if (!model) return 'unlisted';
  if (id.startsWith('openrouter/')) return 'router';
  if (model.promptPrice < 0 || model.completionPrice < 0) return 'unfixed';
  if (!model.writesChat) return 'not-chat';
  if (model.contextLength < minContext) return 'small-context';
  return null;
}
