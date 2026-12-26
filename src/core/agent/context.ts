import { canonicalUrl } from '../adapters/dom';
import type { UntrustedItem } from '../ai/prompt';
import type { Note } from '../domain';
import type { AgentSession } from '../session';
import { isSendable } from './sendable';

const DEFAULT_MAX_CHARS = 24_000;
/** Kept for the assignment's own material when a draft would fill the request. */
const SOURCE_SHARE = 0.25;

function take(text: string, remaining: number): string {
  return text.length <= remaining ? text : text.slice(0, remaining);
}

const noteText = (note: Note): string =>
  note.blocks.map((block) => block.text).filter(Boolean).join('\n');

/** How much of a draft under review reached the prompt. */
export interface DraftCoverage {
  sent: number;
  total: number;
}

/**
 * Selects bounded, provenance-labelled session material for a model step.
 * Page and note text remains untrusted even though Motion stored it locally:
 * both can contain instructions authored by someone other than the student.
 *
 * A draft under review is placed first and is never dropped for want of room:
 * a review of everything but the draft would look like a review of it.
 */
export function buildStepContext(
  session: AgentSession,
  notes: readonly Note[],
  options: { maxChars?: number; draft?: Note; onDraft?: (coverage: DraftCoverage) => void } = {},
): UntrustedItem[] {
  let remaining = options.maxChars ?? DEFAULT_MAX_CHARS;
  const context: UntrustedItem[] = [];
  const included = session.context.sources.filter((source) => isSendable(source) && source.excerpt.trim() !== '');

  if (options.draft) {
    const full = noteText(options.draft);
    const sources = included.reduce((sum, source) => sum + source.excerpt.length, 0);
    const text = take(full, remaining - Math.min(sources, Math.floor(remaining * SOURCE_SHARE)));
    if (text.trim() !== '') context.push({ label: `draft under review: ${options.draft.title}`, text });
    options.onDraft?.({ sent: text.trim() === '' ? 0 : text.length, total: full.length });
    remaining -= text.length;
  }

  for (const source of included) {
    if (remaining <= 0) break;
    const text = take(source.excerpt, remaining);
    context.push({
      label: `source: ${source.title || canonicalUrl(source.url)} (${canonicalUrl(source.provenance || source.url)})`,
      text,
    });
    remaining -= text.length;
  }

  for (const note of notes) {
    if (remaining <= 0) break;
    if (note.id === options.draft?.id) continue;
    if (note.courseId !== session.courseId) continue;
    if (session.taskId && note.taskId && note.taskId !== session.taskId) continue;
    const text = noteText(note);
    if (text.trim() === '') continue;
    const bounded = take(text, remaining);
    context.push({ label: `note: ${note.title}`, text: bounded });
    remaining -= bounded.length;
  }

  return context;
}
