/**
 * One call to an OpenAI-shaped chat endpoint (OpenRouter, Venice, a local server), with the runner's
 * own key. Plain `fetch`, no SDK of any provider's.
 */

export interface ChatAnswer {
  text: string;
  /** The model that answered, as the endpoint says; the one asked for when it does not say. */
  model: string;
  usage: { promptTokens: number | null; completionTokens: number | null; costUsd: number | null };
}

/** The key was refused (401, 402, 403): nothing a retry or another prompt fixes. The runner stops. */
export class KeyRefused extends Error {}

export interface ChatCall {
  endpoint: string;
  apiKey: string | null;
  model: string;
  system: string;
  user: string;
  maxTokens: number;
}

export async function chat(call: ChatCall, fetchImpl: typeof fetch = fetch): Promise<ChatAnswer> {
  const url = `${call.endpoint.replace(/\/+$/, '')}/chat/completions`;
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(call.apiKey ? { authorization: `Bearer ${call.apiKey}` } : {}),
    },
    body: JSON.stringify({
      model: call.model,
      max_tokens: call.maxTokens,
      // Plain strings, never a list of parts: some providers refuse a list on a text-only model.
      messages: [
        { role: 'system', content: call.system },
        { role: 'user', content: call.user },
      ],
    }),
    signal: AbortSignal.timeout(90_000),
  });
  const body = (await response.json().catch(() => null)) as Record<string, any> | null;
  if (!response.ok) {
    // The provider's own words, never the request: the key rides in a header of it.
    const said = typeof body?.error?.message === 'string' ? body.error.message : `HTTP ${response.status}`;
    if ([401, 402, 403].includes(response.status)) throw new KeyRefused(`the model key was refused (${response.status}): ${said}`);
    throw new Error(`the model endpoint answered ${response.status}: ${said}`);
  }
  const content = body?.choices?.[0]?.message?.content;
  const text = typeof content === 'string' ? content : Array.isArray(content) ? content.map((p) => (typeof p?.text === 'string' ? p.text : '')).join('') : '';
  const usage = body?.usage ?? {};
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return {
    text,
    model: typeof body?.model === 'string' && body.model ? body.model : call.model,
    usage: { promptTokens: num(usage.prompt_tokens), completionTokens: num(usage.completion_tokens), costUsd: num(usage.cost) },
  };
}
