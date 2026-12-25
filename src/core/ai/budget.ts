import { ProviderError, type GenerateRequest } from './types';

/**
 * The most text one request may carry: instructions, conversation and course
 * material together. This is what the cloud disclosure promises, so callers
 * trim to fit and the cloud adapters refuse anything that still does not.
 */
export const MAX_REQUEST_CHARS = 24_000;
/** What a caller may fill. The rest is for the line an adapter adds of its own. */
export const MAX_PROMPT_CHARS = MAX_REQUEST_CHARS - 200;

/** The conversation's share, so a long chat cannot crowd out what it is about. */
export const MAX_HISTORY_CHARS = 8_000;
const MAX_TURN_CHARS = 4_000;

type Messages = GenerateRequest['messages'];
const lengthOf = (messages: Messages) => messages.reduce((sum, { content }) => sum + content.length, 0);

export function requestChars({ system, messages }: Pick<GenerateRequest, 'system' | 'messages'>): number {
  return system.length + lengthOf(messages);
}

/**
 * The last check before a request leaves for a cloud provider. It is given
 * every text in the finished body, so what an adapter adds counts as well.
 */
export function assertWithinRequestLimit(texts: readonly string[]): void {
  if (texts.reduce((sum, text) => sum + text.length, 0) <= MAX_REQUEST_CHARS) return;
  throw new ProviderError(
    'bad-request',
    `This request is longer than the ${MAX_REQUEST_CHARS.toLocaleString('en-US')} characters Motion sends at once, so nothing was sent. Shorten your text or leave out a source.`,
  );
}

/** The newest turns that fit, in order, starting with something the student said. */
export function recentTurns(messages: Messages, maxChars = MAX_HISTORY_CHARS): Messages {
  const kept: Messages = [];
  let remaining = maxChars;
  for (const { role, content } of [...messages].reverse()) {
    const text = content.slice(0, MAX_TURN_CHARS);
    if (text.length > remaining) break;
    kept.unshift({ role, content: text });
    remaining -= text.length;
  }
  while (kept[0]?.role === 'assistant') kept.shift();
  return kept;
}

/**
 * Builds a prompt, giving up course material until the whole prompt fits.
 * The result can still be too long when what is left is not material that may
 * be trimmed; the caller, or the check above, then declines to send it.
 */
export function fitPrompt(build: (materialChars: number) => string, maxChars: number): string {
  let material = Math.max(0, maxChars);
  let prompt = build(material);
  while (prompt.length > maxChars && material > 0) {
    material = Math.max(0, material - Math.max(prompt.length - maxChars, 200));
    prompt = build(material);
  }
  return prompt;
}
