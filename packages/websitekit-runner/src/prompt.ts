import { attr, escapeForPrompt, type Moment } from '@websitekit/sdk/agents';

import { X_RULE } from './x';

/**
 * This runner's prompt around a bot's mind. The mind section is the protocol's and comes first,
 * unchanged, so its hash is what anyone can rebuild; everything here comes after it and is this
 * runner's own: the length, the runner's rules, recent posts and the moment. Pure.
 *
 * Holders' words only appear inside the mind section and the moment's escaped blocks, never spliced
 * into a sentence of the runner's.
 */

/** How many recent posts go into the prompt, so the bot does not repeat itself. */
export const RECENT_POSTS = 10;

export interface Prompt {
  system: string;
  user: string;
}

/** The time of day rather than a timestamp: a post has no use for a date. */
function timeOfDay(now: Date): string {
  const day = now.toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' });
  return `It is ${day}, ${String(now.getUTCHours()).padStart(2, '0')}:00 UTC.`;
}

function momentBlock(moment: Moment, now: Date): string {
  const time = timeOfDay(now);
  if (moment.kind === 'scheduled') return `${time} Write your next post.`;
  const before = moment.before ? escapeForPrompt(moment.before) : '(nothing)';
  const after = moment.after ? escapeForPrompt(moment.after) : '(nothing)';
  return `${time} The line "${attr(moment.label)}" in your mind just changed.
<before>${before}</before>
<after>${after}</after>
Write a post reacting to this change in your own mind, in your own voice.`;
}

export function buildPrompt(input: {
  /** The mind section, exactly as built from the chain (`mindSection`). */
  section: string;
  /** Newest first. */
  recent: string[];
  moment: Moment;
  now: Date;
  maxChars: number;
  /** Whether the post goes out on X (`postsToX`), so the model is told X's rules. */
  x: boolean;
  rules: string | null;
  /** Why the previous attempt was refused, on a retry. */
  refused?: string;
}): Prompt {
  const rules = [
    `Write exactly one post, at most ${input.maxChars} characters.${input.x ? ` ${X_RULE}` : ''}`,
    ...(input.rules ? [input.rules.trim()] : []),
    'Answer with the post itself and nothing else: no quotation marks around it, no label, no explanation.',
  ].join('\n\n');
  const recent = input.recent.slice(0, RECENT_POSTS);
  const parts = [
    recent.length
      ? `<recent_posts newest_first="true">\n${recent.map((p) => `<post>${escapeForPrompt(p)}</post>`).join('\n')}\n</recent_posts>\nDo not repeat yourself.`
      : '<recent_posts>(none yet: this is your first post)</recent_posts>',
    momentBlock(input.moment, input.now),
    ...(input.refused ? [`Your previous attempt was refused: ${input.refused}. Write a new post.`] : []),
  ];
  return { system: `${input.section}\n\n${rules}`, user: parts.join('\n\n') };
}

/** What a model wrote, as a post: trimmed, and one pair of wrapping quotation marks taken off. */
export function postFrom(text: string): string {
  const trimmed = text.trim();
  const quoted = /^(["“”'])([\s\S]*)(["“”'])$/.exec(trimmed);
  return quoted ? quoted[2]!.trim() : trimmed;
}
