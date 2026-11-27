import { createHmac } from 'node:crypto';

import type { ChannelConfig } from './config';
import { secretFrom } from './config';
import type { Receipt } from './receipt';
import { postToX, xTextProblem, type XKeys } from './x';

/**
 * Where a run's output goes. Each is an adapter with one method; the runner sends every receipt to
 * every channel, and each decides what of it to say: standard output says everything, a webhook gets
 * the whole receipt, Telegram and X get the post alone and nothing for a failed attempt.
 */
export interface Channel {
  name: string;
  send(receipt: Receipt): Promise<void>;
}

export function stdoutChannel(write: (text: string) => void = (text) => process.stdout.write(text)): Channel {
  return {
    name: 'stdout',
    async send(r) {
      const brain = r.brain?.refused ? ` (its brain line chose ${r.brain.chosen?.model}: refused, ${r.brain.refused})` : '';
      if (r.kind === 'failed') write(`#${r.id} failed on ${r.model}${brain}: ${r.failure}\n`);
      else write(`#${r.id} ${r.kind}${r.moment?.kind === 'reaction' ? ` to ${r.moment.key}` : ''} by ${r.model}${brain}\n${r.body}\n`);
    },
  };
}

/**
 * Each receipt POSTed as JSON. With a secret, signed: `x-websitekit-signature: sha256=<hex>` over the
 * exact body, so the receiver can tell it came from this runner.
 */
export function webhookChannel(url: string, secret: string | null, fetchImpl: typeof fetch = fetch): Channel {
  return {
    name: `webhook ${new URL(url).host}`,
    async send(r) {
      const body = JSON.stringify(r);
      const headers: Record<string, string> = { 'content-type': 'application/json' };
      if (secret) headers['x-websitekit-signature'] = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
      const response = await fetchImpl(url, { method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(20_000) });
      if (!response.ok) throw new Error(`the webhook answered ${response.status}`);
    },
  };
}

/**
 * The post, sent by the runner's own Telegram bot (made with @BotFather, free) to a chat or channel
 * it can post in. The token is in every Bot API address, so a failure names Telegram's words only.
 */
export function telegramChannel(token: string, chat: string, fetchImpl: typeof fetch = fetch): Channel {
  return {
    name: `telegram ${chat}`,
    async send(r) {
      if (r.kind === 'failed' || !r.body) return;
      const response = await fetchImpl(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chat, text: r.body, link_preview_options: { is_disabled: true } }),
        signal: AbortSignal.timeout(20_000),
      });
      const said = (await response.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
      if (!response.ok || !said?.ok) throw new Error(`Telegram refused sendMessage: ${said?.description ?? `HTTP ${response.status}`}`);
    },
  };
}

/**
 * The post, on the X account the four keys are (an app of the runner's own in X's developer console,
 * with write access). A runner with this channel writes every post to X's rules (`xTextProblem`);
 * one that would break them anyway (a receipt written before the channel was added) is not sent.
 */
export function xChannel(keys: XKeys, fetchImpl: typeof fetch = fetch): Channel {
  return {
    name: 'x',
    async send(r) {
      if (r.kind === 'failed' || !r.body) return;
      const problem = xTextProblem(r.body);
      if (problem) throw new Error(`not sent to X: ${problem}`);
      await postToX(keys, r.body, fetchImpl);
    },
  };
}

/** The configured channels, with their secrets read from the environment now. */
export function channelsOf(configs: readonly ChannelConfig[], env: Record<string, string | undefined>, fetchImpl: typeof fetch = fetch): Channel[] {
  return configs.map((c) => {
    if (c.kind === 'stdout') return stdoutChannel();
    if (c.kind === 'webhook') return webhookChannel(c.url, c.secretEnv ? secretFrom(env, c.secretEnv) : null, fetchImpl);
    if (c.kind === 'x') {
      const keys = {
        apiKey: secretFrom(env, c.apiKeyEnv),
        apiSecret: secretFrom(env, c.apiSecretEnv),
        accessToken: secretFrom(env, c.accessTokenEnv),
        accessSecret: secretFrom(env, c.accessSecretEnv),
      };
      return xChannel(keys, fetchImpl);
    }
    return telegramChannel(secretFrom(env, c.tokenEnv), c.chat, fetchImpl);
  });
}
