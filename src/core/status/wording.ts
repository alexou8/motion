import type { StatusClaim } from '../domain';

/**
 * Reads completion wording from a coursework row.
 *
 * A false "submitted" silences the reminder a student needed, so this is a
 * whitelist, not a search: a cell counts only when the *whole* of it is a
 * status statement Motion knows. "Not submitted", "Must be submitted online"
 * and "Graded out of 10" all contain a completion word and none of them match
 * a completion pattern. Wording outside the lists yields no claim at all.
 */

const LABEL = /^(?:(?:completion|submission|evaluation|current)\s+status|status|submission|evaluation)\s*[:-]\s*/i;

const NOT_SUBMITTED: readonly RegExp[] = [
  /^(?:not|never)(?: yet)?(?: been)? (?:submitted|turned in|handed in|completed?|started|attempted)$/i,
  /^un-?submitted$/i,
  /^incomplete$/i,
  /^(?:0|no) submissions?(?:,? ?(?:0|no) files?)?(?: yet| received| found| made)?$/i,
  /^nothing (?:submitted|handed in|turned in)(?: yet)?$/i,
  /^submitted ?:? ?(?:no|none|0|false)$/i,
];

const REOPENED: readonly RegExp[] = [
  /^re-?opened(?: for (?:submissions?|resubmissions?|revisions?))?$/i,
  /^resubmission (?:required|requested|needed)$/i,
  /^returned for (?:revisions?|resubmission)$/i,
  /^revisions? (?:required|requested)$/i,
];

const SUBMITTED: readonly RegExp[] = [
  /^(?:submitted|turned in|handed in)(?: late)?$/i,
  /^submitted ?: ?yes$/i,
  /^submitted \(?[1-9]\d* files?\)?$/i,
  /^[1-9]\d* submissions?(?:,? ?\d+ files?)?$/i,
];

const GRADED: readonly RegExp[] = [/^(?:graded|completed|evaluated)$/i];
/** Matched loosely: a started attempt never marks anything finished. */
const IN_PROGRESS: readonly RegExp[] = [/^attempt \d+\b/i, /^in[ -]progress$/i];

/** "Submitted on Oct 3, 2025 4:12 PM": a completion word followed only by a date. */
const DATED = /^(submitted|turned in|handed in|completed|graded|evaluated)\s*[:,-]?\s*(?:on\s+)?(.+)$/i;
const DATE_ONLY =
  /^(?:(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?,?\s+)?(?:(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,?\s+\d{4})?|\d{1,2}\s+(?:jan|feb|mar|apr|may|june?|july?|aug|sept?|oct|nov|dec)[a-z]*\.?(?:,?\s+\d{4})?|\d{4}-\d{2}-\d{2})(?:,?\s+(?:at\s+)?\d{1,2}:\d{2}(?:\s*[ap]m)?)?$/i;

function claimFor(text: string): StatusClaim | null {
  const matches = (patterns: readonly RegExp[]) => patterns.some((pattern) => pattern.test(text));
  if (matches(REOPENED)) return 'reopened';
  if (matches(NOT_SUBMITTED)) return 'not-submitted';
  if (matches(GRADED)) return 'graded';
  if (matches(SUBMITTED)) return 'submitted';
  if (matches(IN_PROGRESS)) return 'in-progress';
  const dated = text.match(DATED);
  if (dated?.[1] && dated[2] && DATE_ONLY.test(dated[2]))
    return /^(?:graded|completed|evaluated)$/i.test(dated[1]) ? 'graded' : 'submitted';
  return null;
}

function normalize(text: string): string {
  return text.replace(/\s+/g, ' ').trim().replace(/[.!]+$/, '').trim();
}

/** Safest first: a row that says both "Graded" and "Not submitted" is not done. */
const PRECEDENCE: readonly StatusClaim[] = [
  'reopened',
  'not-submitted',
  'graded',
  'submitted',
  'in-progress',
];

/**
 * @param cells the row's status-bearing text, one entry per cell or block,
 *   with titles, dates and instructions already removed by the adapter
 */
export function readStatusWording(
  cells: readonly string[],
): { claim: StatusClaim; raw: string } | null {
  const found = new Map<StatusClaim, string>();
  for (const cell of cells) {
    for (const part of cell.split(/[|·•;\n]|\s[—–]\s|\s-\s/)) {
      const whole = normalize(part).replace(LABEL, '');
      const candidates = claimFor(whole) ? [whole] : whole.split(/,\s*/).map(normalize);
      for (const candidate of candidates) {
        const claim = claimFor(candidate);
        if (claim && !found.has(claim)) found.set(claim, candidate.slice(0, 300));
      }
    }
  }
  for (const claim of PRECEDENCE) {
    const raw = found.get(claim);
    if (raw !== undefined) return { claim, raw };
  }
  return null;
}
