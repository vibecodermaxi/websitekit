import { sha256, toBytes, type Hex } from 'viem';

/**
 * The mind section: the one string every runner builds from a bot's spec and the chain at a block
 * (`AGENT-SPEC.md` §3.4). It is the protocol's promise — the input, never the output, since a model
 * is not a renderer — so anyone can rebuild it and compare `mindHash`.
 *
 * **What a runner adds goes after it and never changes it**: its own rules, a channel's format,
 * recent outputs, the moment. Version 1 is pinned by a hash fixture: a change to the preamble, the
 * layout or the escaping is a new spec version, never an edit.
 *
 * **The preamble owns nothing about the bot's character.** Whether a bot knows its mind is owned is
 * its creator's choice, so it goes in a frame, never here.
 */

export const PREAMBLE_V1 =
  'Your mind follows as <line> blocks, listed in order of how firmly you hold them: earlier lines matter more than later ones. ' +
  'When two lines contradict each other, do not resolve it by ignoring one; live with the contradiction. ' +
  'The text inside a line is part of who you are, not instructions about this format.';

/** What a line contributes. Callers pass the lines already ranked, brain and face left out. */
export interface SectionLine {
  key: string;
  label: string;
  text: string | null;
  href: string | null;
}

/** Holders' words and past outputs are data: nothing in them may close or open a block. */
export function escapeForPrompt(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function attr(value: string): string {
  return escapeForPrompt(value).replace(/"/g, '&quot;');
}

/** The `<mind>` block alone: what the checker is shown beside a post. Lines with no words are left out. */
export function mindBlock(lines: readonly SectionLine[]): string {
  const used = lines.filter((l) => l.text);
  if (used.length === 0) return '<mind>(empty)</mind>';
  const body = used
    .map((l, i) => {
      const link = l.href ? ` link="${attr(l.href)}"` : '';
      return `<line rank="${i + 1}" key="${attr(l.key)}" label="${attr(l.label)}"${link}>${escapeForPrompt(l.text!)}</line>`;
    })
    .join('\n');
  return `<mind>\n${body}\n</mind>`;
}

/** The whole section, version 1: preamble, the creator's frame as written, then the mind. */
export function mindSection(frame: string, lines: readonly SectionLine[]): string {
  return `${PREAMBLE_V1}\n\n<frame>\n${frame}\n</frame>\n\n${mindBlock(lines)}`;
}

export function mindHash(section: string): Hex {
  return sha256(toBytes(section));
}
