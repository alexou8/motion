import type { CourseTask, DeadlineReading, Provenance } from '../domain';
import { deadlineInstant, isDated, type Caveat, type DeadlineVerdict, type SetAsideReason } from '../deadlines';
import { dueDateLabel } from './dueLabel';

/**
 * The words the panel uses for a verdict. Kept beside the rules rather than in
 * a component, so every statement about a date can be checked in a test.
 */

/** What to call a source in a sentence. */
export function sourceName(reading: DeadlineReading): string {
  const { pageType, pageTitle } = reading.provenance;
  switch (reading.source) {
    case 'student':
      return 'your own date';
    case 'calendar':
      return 'the course calendar';
    case 'announcement':
      return 'an announcement';
    case 'content':
      if (pageType === 'assignment') return 'the instructions';
      return /\b(?:syllabus|course outline)\b/i.test(pageTitle) ? 'the syllabus' : 'a course page';
    case 'assignment-page':
      if (/^quiz/.test(pageType)) return 'the quiz list';
      if (/^discussion/.test(pageType)) return 'the discussion page';
      return pageType === 'assignment-list' ? 'the assignment list' : 'the assignment page';
  }
}

export interface DateCitation {
  /** True when the date is the student's own, which no page can be quoted for. */
  own: boolean;
  provenance: Provenance;
  /** The words to look for on that page. Never set for the student's own date. */
  quote: string;
  readAt: string;
}

/**
 * Where the date in use came from. The page and its wording always come from
 * one reading: the row's own page may never have said what another source did.
 */
export function dateCitation(task: CourseTask, { driver, due }: Pick<DeadlineVerdict, 'driver' | 'due'>): DateCitation {
  const provenance = driver?.provenance ?? task.provenance;
  const own = driver?.source === 'student';
  return {
    own,
    provenance,
    quote: own ? '' : (driver?.due ?? due).raw,
    readAt: driver?.lastObservedAt ?? due.lastObservedAt ?? provenance.capturedAt,
  };
}

export const sentenceCase = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

function namesOf(readings: readonly DeadlineReading[]): string {
  const names = [...new Set(readings.map(sourceName))];
  return names.length <= 1 ? (names[0] ?? 'a source') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** One sentence saying what is wrong, or null when nothing needs attention. */
export function deadlineHeadline(verdict: DeadlineVerdict): string | null {
  if (verdict.state === 'conflict') {
    const [first, second, third] = verdict.groups.map((group) => namesOf(group.readings));
    if (third) return `${verdict.groups.length} different dates are given, up to ${verdict.gap} apart`;
    if (first === second) return `${sentenceCase(first!)} gives two dates, ${verdict.gap} apart`;
    return `${sentenceCase(first!)} and ${second} disagree by ${verdict.gap}`;
  }
  if (verdict.state === 'moved' && verdict.move && verdict.move.from.channel !== verdict.move.to.channel)
    return `A newer reading, from ${sourceName(verdict.move.to)}, is ${verdict.move.gap} ${verdict.move.direction}`;
  if (verdict.state === 'moved' && verdict.move)
    return `${sentenceCase(sourceName(verdict.move.to))} moved this date ${verdict.move.gap} ${verdict.move.direction}`;
  return null;
}

/** Which date applies meanwhile, and why. */
export function deadlineInUse(verdict: DeadlineVerdict, timeZone: string): string {
  const label = dueDateLabel(verdict.due, timeZone);
  if (verdict.state !== 'conflict') return `Motion now uses ${label}.`;
  if (verdict.chosen) {
    const asked = `You settled on ${dueDateLabel(verdict.chosen.due, timeZone)}. A different date has been read since, so Motion is asking again.`;
    return verdict.decidedByStudent ? asked : `${asked} Until you answer, reminders use the earlier date.`;
  }
  const allPassed = verdict.groups.every((group) => group.passed);
  return allPassed
    ? `Both dates have passed. Motion shows the latest, ${label}.`
    : `Until you choose, reminders use the earliest date that has not passed: ${label}.`;
}

export const CAVEAT_TEXT: Record<Caveat, string> = {
  'date-only': 'No time is given, so Motion counts the whole day.',
  'no-zone': 'No time zone is stated, so Motion assumed yours.',
  'zone-mismatch': 'Two sources are a few hours apart and only one names its time zone. Motion treats them as one deadline and uses the earlier time.',
  midnight: '12:00 AM is the very start of that day, not the end of it.',
  'year-inferred': 'No year is written, so Motion used the nearest one.',
  'ambiguous-format': 'The day and month could be swapped.',
  unreadable: 'Motion could not read a date in this text.',
  'availability-only': 'This is when the item closes. No due date is shown.',
  'weaker-reading': 'A later reading was less clear, so Motion kept the clearer one.',
};

export const SET_ASIDE_TEXT: Record<SetAsideReason, string> = {
  overruled: 'Not used: you chose a different date.',
  outdated: 'Not used: read before another source changed. Open it again to check.',
  'other-term': 'Not used: over six months from the course date, so probably another term.',
  'ambiguous-format': 'Not used: the day and month could be swapped.',
  availability: 'Not used: this is when the item closes, not when it is due.',
  'weaker-reading': 'Not used: less clear than an earlier reading.',
};

const MIDNIGHT_NOTE = 'One source says 12:00 AM and another 11:59 PM on the same day. That is often a typing slip, but the two are almost a day apart.';

/** The rules that applied, in plain words. */
export function deadlineNotes(verdict: DeadlineVerdict): string[] {
  return [
    ...(verdict.midnightSlip ? [MIDNIGHT_NOTE] : []),
    ...verdict.caveats.filter((caveat) => !(verdict.midnightSlip && caveat === 'midnight')).map((caveat) => CAVEAT_TEXT[caveat]),
  ];
}

const STALE_AFTER_MS = 7 * 86_400_000;

/** A disagreement about dates long gone is history, not something to settle. */
export function deadlineNeedsAnswer(verdict: DeadlineVerdict, now: Date, timeZone: string): boolean {
  if (verdict.state !== 'conflict' && verdict.state !== 'moved') return false;
  const last = verdict.groups.at(-1)?.lead.due;
  return Boolean(last && isDated(last) && deadlineInstant(last, timeZone) >= now.getTime() - STALE_AFTER_MS);
}

export const byDue = (a: CourseTask, b: CourseTask): number =>
  (a.due.iso ?? '9').localeCompare(b.due.iso ?? '9') || a.title.localeCompare(b.title);
