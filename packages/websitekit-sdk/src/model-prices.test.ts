import { describe, expect, it } from 'vitest';

import { callCost, modelRefusal, parseOpenRouterModels, parseVeniceModels, promptTokensOf, type ModelPrices } from './model-prices';

// The parsers' first runner's tests, moved here with them (2026-11-19).

const model = (id: string, prompt: number, completion: number, context = 32_000, text = true) => ({
  id,
  name: id,
  promptPrice: prompt,
  completionPrice: completion,
  contextLength: context,
  writesChat: text,
});

describe('parseOpenRouterModels', () => {
  it("reads OpenRouter's shape and leaves out what it cannot read", () => {
    const prices = parseOpenRouterModels({
      data: [
        {
          id: 'a/b',
          pricing: { prompt: '0.000001', completion: '0.000002' },
          context_length: 8192,
          architecture: { output_modalities: ['text'] },
        },
        { id: 'no/price', pricing: {}, context_length: 8192 },
        { pricing: { prompt: '0', completion: '0' } },
      ],
    });
    expect([...prices.keys()]).toEqual(['a/b']);
    expect(prices.get('a/b')).toEqual(model('a/b', 0.000001, 0.000002, 8192));
    expect(parseOpenRouterModels(null).size).toBe(0);
  });

  it('marks what does not answer a chat in words: a batch-only model, a music or image model', () => {
    const row = (id: string, extra: Record<string, unknown>) => ({ id, pricing: { prompt: '0', completion: '0' }, context_length: 8192, ...extra });
    const prices = parseOpenRouterModels({
      data: [
        row('a/chat', { architecture: { output_modalities: ['text'] }, endpoints: ['/api/v1/chat/completions', '/api/v1/messages'] }),
        row('a/chat:batch', { architecture: { output_modalities: ['text'] }, endpoints: ['/api/v1/batches'] }),
        row('google/lyria', { architecture: { output_modalities: ['text', 'audio'] }, endpoints: ['/api/v1/chat/completions'] }),
        row('a/image', { architecture: { output_modalities: ['image', 'text'] }, endpoints: ['/api/v1/chat/completions'] }),
        row('a/picture-only', { architecture: { output_modalities: ['image'] }, endpoints: ['/api/v1/chat/completions'] }),
      ],
    });
    expect([...prices.values()].map((m) => [m.id, m.writesChat])).toEqual([
      ['a/chat', true],
      ['a/chat:batch', false],
      ['google/lyria', false],
      ['a/image', false],
      ['a/picture-only', false],
    ]);
  });
});

describe('parseVeniceModels', () => {
  // A row as Venice's own /models answered on 2026-11-19, trimmed to what is read, plus its extended price.
  const real = {
    id: 'openai-gpt-oss-120b',
    type: 'text',
    context_length: 128000,
    model_spec: {
      name: 'OpenAI GPT OSS 120B',
      offline: false,
      availableContextTokens: 128000,
      pricing: {
        input: { usd: 0.07, diem: 0.07 },
        output: { usd: 0.3, diem: 0.3 },
        extended: { context_token_threshold: 200000, input: { usd: 9, diem: 9 }, output: { usd: 9, diem: 9 } },
      },
    },
  };

  it('reads USD per million tokens as USD per token, at the base price a post pays', () => {
    const m = parseVeniceModels({ data: [real] }).get('openai-gpt-oss-120b')!;
    expect(m).toEqual({ id: 'openai-gpt-oss-120b', name: 'OpenAI GPT OSS 120B', promptPrice: 0.07e-6, completionPrice: 0.3e-6, contextLength: 128000, writesChat: true });
    expect(callCost(m, 2_500, 1_024)).toBeCloseTo(2_500 * 0.07e-6 + 1_024 * 0.3e-6, 12);
  });

  it('leaves out what has no price, and marks offline or non-text models as not answering', () => {
    const spec = (extra: Record<string, unknown>) => ({ ...real.model_spec, ...extra });
    const prices = parseVeniceModels({
      data: [
        { ...real, id: 'no-price', model_spec: spec({ pricing: { input: { usd: 1 } } }) },
        { ...real, id: 'offline', model_spec: spec({ offline: true }) },
        { ...real, id: 'an-image', type: 'image' },
        { ...real, id: 'spec-context', context_length: undefined },
      ],
    });
    expect([...prices.keys()]).toEqual(['offline', 'an-image', 'spec-context']);
    expect(prices.get('offline')!.writesChat).toBe(false);
    expect(prices.get('an-image')!.writesChat).toBe(false);
    expect(prices.get('spec-context')!.contextLength).toBe(128000);
    expect(parseVeniceModels(null).size).toBe(0);
  });
});

describe('callCost and promptTokensOf', () => {
  it('prices a call on both halves', () => {
    expect(callCost(model('p', 1, 0), 10, 0)).toBe(10);
    expect(callCost(model('c', 0, 1), 0, 7)).toBe(7);
  });

  it('counts a token for every three characters, rounding up', () => {
    expect(promptTokensOf(0)).toBe(0);
    expect(promptTokensOf(3)).toBe(1);
    expect(promptTokensOf(4)).toBe(2);
  });
});

describe('modelRefusal', () => {
  const PRICES: ModelPrices = new Map(
    [
      model('ok/model', 1e-6, 1e-6),
      model('short/model', 0, 0, 4_096),
      model('image/model', 0, 0, 32_000, false),
      model('openrouter/auto', -1, -1),
      model('openrouter/free', 0, 0),
      model('odd/negative', 0, -1),
    ].map((m) => [m.id, m]),
  );

  it('names each reason a model cannot be run, and none for one that can', () => {
    expect(modelRefusal('ok/model', PRICES, 8_192)).toBeNull();
    expect(modelRefusal('made/up', PRICES, 8_192)).toBe('unlisted');
    expect(modelRefusal('openrouter/free', PRICES, 8_192)).toBe('router');
    expect(modelRefusal('openrouter/auto', PRICES, 8_192)).toBe('router');
    expect(modelRefusal('odd/negative', PRICES, 8_192)).toBe('unfixed');
    expect(modelRefusal('image/model', PRICES, 8_192)).toBe('not-chat');
    expect(modelRefusal('short/model', PRICES, 8_192)).toBe('small-context');
  });

  it('holds the context limit at its edge', () => {
    expect(modelRefusal('short/model', PRICES, 4_096)).toBeNull();
    expect(modelRefusal('short/model', PRICES, 4_097)).toBe('small-context');
  });
});
