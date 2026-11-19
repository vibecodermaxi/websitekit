import { describe, expect, it } from 'vitest';
import { callCost, type MindLine, type ModelPrices } from '@websitekit/sdk/agents';

import { brainRefusal, chooseBrain, type BrainTerms } from './brain';

const model = (id: string, prompt: number, completion: number, context = 32_000, text = true) => ({
  id,
  name: id,
  promptPrice: prompt,
  completionPrice: completion,
  contextLength: context,
  writesChat: text,
});

const PRICES: ModelPrices = new Map(
  [model('cheap/model', 1e-7, 1e-7), model('dear/model', 1e-4, 1e-4), model('small/context', 0, 0, 2_000), model('openrouter/free', 0, 0)].map((m) => [m.id, m]),
);

const TERMS: BrainTerms = {
  provider: 'openrouter',
  fallback: 'own/model',
  ceiling: { usdPerPost: 0.01, prices: 'openrouter' },
  prices: PRICES,
  promptTokens: 2_000,
  maxTokens: 1_000,
};

function brainLine(provider: string, id: string): MindLine {
  return {
    key: 'model',
    kind: 'brain',
    open: false,
    label: 'My brain',
    text: null,
    source: 'chain',
    href: null,
    brain: { provider, model: id },
    contentHash: null,
    charged: 5n,
    holder: null,
    boughtAt: 0n,
    rented: false,
  };
}

describe('brainRefusal: the ceiling either side of its limit', () => {
  it('pays for a brain costing exactly the ceiling, and refuses one a fraction over', () => {
    const cost = callCost(PRICES.get('cheap/model')!, 2_000, 1_000);
    expect(brainRefusal({ provider: 'openrouter', model: 'cheap/model' }, { ...TERMS, ceiling: { usdPerPost: cost, prices: 'openrouter' } })).toBeNull();
    expect(brainRefusal({ provider: 'openrouter', model: 'cheap/model' }, { ...TERMS, ceiling: { usdPerPost: cost * 0.999, prices: 'openrouter' } })).toMatch(
      /over this runner’s ceiling/,
    );
  });

  it('prices the prompt actually being sent: a longer one can cross the ceiling', () => {
    const at = callCost(PRICES.get('cheap/model')!, 2_000, 1_000);
    const terms = { ...TERMS, ceiling: { usdPerPost: at, prices: 'openrouter' as const } };
    expect(brainRefusal({ provider: 'openrouter', model: 'cheap/model' }, terms)).toBeNull();
    expect(brainRefusal({ provider: 'openrouter', model: 'cheap/model' }, { ...terms, promptTokens: 2_001 })).not.toBeNull();
  });

  it('refuses what cannot be priced or run: unlisted, a router, too small for the prompt, another provider, no list', () => {
    expect(brainRefusal({ provider: 'openrouter', model: 'made/up' }, TERMS)).toBe('its provider does not list it');
    expect(brainRefusal({ provider: 'openrouter', model: 'openrouter/free' }, TERMS)).toBe('it picks a model by itself');
    expect(brainRefusal({ provider: 'openrouter', model: 'small/context' }, TERMS)).toBe('it cannot hold this prompt');
    expect(brainRefusal({ provider: 'venice', model: 'cheap/model' }, TERMS)).toBe('this runner runs openrouter models only');
    expect(brainRefusal({ provider: 'openrouter', model: 'cheap/model' }, { ...TERMS, prices: null })).toBe('openrouter’s prices could not be read');
  });

  it('with a list instead of a price, pays for exactly what is on it', () => {
    const terms: BrainTerms = { ...TERMS, ceiling: { models: ['dear/model'] }, prices: null };
    expect(brainRefusal({ provider: 'openrouter', model: 'dear/model' }, terms)).toBeNull();
    expect(brainRefusal({ provider: 'openrouter', model: 'cheap/model' }, terms)).toBe('it is not on this runner’s list');
  });
});

describe('chooseBrain', () => {
  it('writes with the brain seat’s model when the runner will pay for it', () => {
    expect(chooseBrain([brainLine('openrouter', 'cheap/model')], TERMS)).toEqual({
      model: 'cheap/model',
      chosen: { provider: 'openrouter', model: 'cheap/model' },
      refused: null,
    });
  });

  it('falls back to the runner’s own model over the ceiling, and says why', () => {
    const choice = chooseBrain([brainLine('openrouter', 'dear/model')], TERMS);
    expect(choice.model).toBe('own/model');
    expect(choice.chosen).toEqual({ provider: 'openrouter', model: 'dear/model' });
    expect(choice.refused).toMatch(/^it costs up to \$\d\.\d\d a post, over this runner’s ceiling of \$0\.01$/);
  });

  it('never measures the runner’s own model, and uses it for a bot with no brain seat', () => {
    // The runner's own model is not on its price list here, and it still writes.
    expect(chooseBrain([brainLine('openrouter', 'own/model')], TERMS)).toEqual({ model: 'own/model', chosen: { provider: 'openrouter', model: 'own/model' }, refused: null });
    expect(chooseBrain([], TERMS)).toEqual({ model: 'own/model', chosen: null, refused: null });
  });
});
