import type { CourseTask, DeadlineReading, DeadlineSource, DueDate } from '../domain';
import { civilTime, endOfCivilDay, statedClock, usableZone } from './civil';
import { agree, describeGap, isDated, isStartOfDaySlip, relate, repeats, restates, suppliesTime } from './compare';
import { isStructured, ledgerOf } from './ledger';

/**
 * Compares everything a course has said about one deadline.
 *
 * Pure and deterministic: the same readings, decision and clock always give
 * the same answer, and every exclusion carries the reason shown to the
 * student. The one bias is deliberate. While sources disagree, the earliest
 * date that has not passed drives reminders, because a reminder that comes too
 * early costs less than one that comes too late.
 */

export type DeadlineState = 'none' | 'agreed' | 'conflict' | 'moved' | 'uncertain';

export type Caveat =
  | 'date-only'
  | 'no-zone'
  | 'zone-mismatch'
  | 'midnight'
  | 'year-inferred'
  | 'ambiguous-format'
  | 'unreadable'
  | 'availability-only'
  | 'weaker-reading';

export type SetAsideReason = 'overruled' | 'outdated' | 'other-term' | 'ambiguous-format' | 'availability' | 'weaker-reading';

export interface DateGroup {
  /** The most precise wording of this date among its sources. */
  lead: DeadlineReading;
  readings: DeadlineReading[];
  passed: boolean;
}

export interface DeadlineMove {
  from: DeadlineReading;
  to: DeadlineReading;
  noticedAt: string;
  direction: 'earlier' | 'later';
  gap: string;
  acknowledged: boolean;
}

export interface DeadlineVerdict {
  state: DeadlineState;
  /** What reminders and lists use. Falls back to the row's own date field. */
  due: DueDate;
  driver: DeadlineReading | null;
  /** Distinct dates still in contention, earliest first. */
  groups: DateGroup[];
  /** How far apart the earliest and latest are, when there is a conflict. */
  gap: string | null;
  /** 12:00 AM at the start of a day against 11:59 PM at the end of it. */
  midnightSlip: boolean;
  move: DeadlineMove | null;
  caveats: Caveat[];
  /** The caveats that leave the date itself in question. */
  doubts: Caveat[];
  setAside: { reading: DeadlineReading; reason: SetAsideReason }[];
  suggestions: DeadlineReading[];
  /** True while the student's own choice or correction is what applies. */
  decidedByStudent: boolean;
  /** The reading the student last settled on, while its source still says it. */
  chosen: DeadlineReading | null;
}

export interface VerdictOptions {
  now: Date;
  timeZone: string;
}

export type DatedReading = DeadlineReading & { due: DueDate & { iso: string } };
export const dated = (reading: DeadlineReading): reading is DatedReading => isDated(reading.due);

/** A text date further than this from the LMS date is taken to be another term's. */
const OTHER_TERM_MS = 180 * 86_400_000;
const NO_DATE: DueDate = { iso: null, raw: '', zoneEvidence: 'none', timeAssumed: false, confidence: 'low' };
/** An unacknowledged move stops being news after this long. */
const MOVE_NEWS_MS = 14 * 86_400_000;

const SOURCE_ORDER: readonly DeadlineSource[] = ['student', 'assignment-page', 'calendar', 'announcement', 'content'];

/** The last moment a deadline can still be met. A bare date lasts all day. */
export function deadlineInstant(due: DueDate & { iso: string }, timeZone: string): number {
  return due.timeAssumed ? endOfCivilDay(due.iso, usableZone(due.timeZone, timeZone)) : Date.parse(due.iso);
}

/**
 * Whether two readings give one deadline. Sources a few hours apart may be one
 * time written in two zones, but the student's own date is never in doubt that
 * way: they typed it in their zone, looking at what the source said.
 */
export function sameDeadline(a: DatedReading, b: DatedReading, timeZone: string): boolean {
  const relation = relate(a.due, b.due, timeZone);
  if (relation === 'zone') return a.source !== 'student' && b.source !== 'student';
  return relation !== 'different';
}

/**
 * Best wording first. A stated time still beats a bare date, so choosing
 * "October 14" does not discard the 5:00 PM another source gives for that day.
 */
function byPrecision(timeZone: string, chosenId: string | undefined) {
  return (a: DatedReading, b: DatedReading): number =>
    Number(a.due.timeAssumed) - Number(b.due.timeAssumed) ||
    Number(b.id === chosenId) - Number(a.id === chosenId) ||
    deadlineInstant(a.due, timeZone) - deadlineInstant(b.due, timeZone) ||
    Number(b.due.zoneEvidence === 'explicit') - Number(a.due.zoneEvidence === 'explicit') ||
    SOURCE_ORDER.indexOf(a.source) - SOURCE_ORDER.indexOf(b.source) ||
    a.id.localeCompare(b.id);
}

function group(readings: DatedReading[], chosenId: string | undefined, { now, timeZone }: VerdictOptions): (DateGroup & { lead: DatedReading; readings: DatedReading[] })[] {
  const groups: DatedReading[][] = [];
  // Exact times first, so a bare date joins the time it matches rather than
  // gluing two different times on the same day into one "agreement".
  for (const reading of [...readings].sort(byPrecision(timeZone, chosenId))) {
    // A time joins only if it fits everyone there: one that names no zone may be
    // either of two that do, which does not make those two the same.
    const home = groups.find((members) => (reading.due.timeAssumed ? members.slice(0, 1) : members)
      .every((member) => sameDeadline(member, reading, timeZone)));
    if (home) home.push(reading);
    else groups.push([reading]);
  }
  return groups
    .map((members) => ({
      lead: members[0]!,
      readings: members,
      passed: deadlineInstant(members[0]!.due, timeZone) < now.getTime(),
    }))
    .sort((a, b) => deadlineInstant(a.lead.due, timeZone) - deadlineInstant(b.lead.due, timeZone));
}

/**
 * A source last read before another source moved away from the very date it
 * shows. It is not disagreeing; it has not been looked at since.
 */
function isOutdated(reading: DatedReading, all: DatedReading[], timeZone: string): boolean {
  return all.some(
    (other) =>
      other.channel !== reading.channel &&
      isStructured(other.source) &&
      other.supersededAt !== null &&
      other.supersededAt > reading.lastObservedAt &&
      agree(other.due, reading.due, timeZone) &&
      // The other source must still be saying something else, and not the same day with its time added.
      !all.some((now) => now.channel === other.channel && now.supersededAt === null && !now.tentative
        && (agree(now.due, reading.due, timeZone) || restates(other.due, now.due, timeZone))),
  );
}

/** Follows a source the student chose through any later change it made. */
function currentOf(id: string, readings: DeadlineReading[]): DeadlineReading | null {
  let found = readings.find((entry) => entry.id === id);
  for (let hops = 0; found?.supersededBy && hops < readings.length; hops += 1) {
    const nextId = found.supersededBy;
    const next = readings.find((entry) => entry.id === nextId);
    if (!next) break;
    found = next;
  }
  return found && found.supersededAt === null && found.standing === 'observed' ? found : null;
}

/** `seenAs` holds every reading that has stated the new date since it moved. */
type FoundMove = Omit<DeadlineMove, 'acknowledged'> & { seenAs: string[] };

function findMove(members: DatedReading[], all: DatedReading[], options: VerdictOptions): FoundMove | null {
  let latest: FoundMove | null = null;
  const before = (reading: DatedReading) => all
    .filter((entry) => entry.supersededBy === reading.id && entry.standing === 'observed' && !entry.tentative)
    .sort((a, b) => b.lastObservedAt.localeCompare(a.lastObservedAt))[0];
  for (const to of members) {
    if (to.source === 'student') continue;
    // A time added to the same day is not the move; what came before it may be.
    let since = to;
    const seenAs = [to.id];
    let from = before(to);
    while (from && restates(from.due, to.due, options.timeZone) && !seenAs.includes(from.id)) {
      since = from;
      seenAs.push(from.id);
      from = before(from);
    }
    if (!from || seenAs.includes(from.id)) continue;
    if (latest && latest.noticedAt >= since.firstObservedAt) continue;
    latest = {
      from,
      to,
      seenAs,
      noticedAt: since.firstObservedAt,
      direction: Date.parse(to.due.iso) < Date.parse(from.due.iso) ? 'earlier' : 'later',
      gap: describeGap(from.due, to.due, options.timeZone),
    };
  }
  return latest;
}

function caveatsFor(members: DatedReading[], timeZone: string): Caveat[] {
  const lead = members[0]!;
  const caveats: Caveat[] = [];
  if (lead.role === 'availability-end') caveats.push('availability-only');
  if (lead.due.confidence === 'low' && lead.role === 'due') caveats.push('ambiguous-format');
  if (lead.source === 'student') return caveats;
  if (lead.due.timeAssumed) caveats.push('date-only');
  // Only a source that states a time can say whose clock it is on.
  const alike = members.filter((entry) => entry.due.timeAssumed === lead.due.timeAssumed);
  if (!alike.some((entry) => entry.due.zoneEvidence === 'explicit')) caveats.push('no-zone');
  if (members.some((entry) => relate(lead.due, entry.due, timeZone) === 'zone')) caveats.push('zone-mismatch');
  if (!lead.due.timeAssumed && civilTime(lead.due.iso, statedClock(lead.due, timeZone)).minute === 0)
    caveats.push('midnight');
  if (!members.some((entry) => /\b\d{4}\b/.test(entry.due.raw)) && members.every((entry) => entry.due.confidence !== 'high'))
    caveats.push('year-inferred');
  return caveats;
}

export function reconcileDeadline(task: CourseTask, options: VerdictOptions): DeadlineVerdict {
  const { now, timeZone } = options;
  const { readings, decision } = ledgerOf(task);
  const all = readings.filter(dated);
  const setAside: DeadlineVerdict['setAside'] = [];
  const offered = all.filter((entry) =>
    entry.standing === 'suggested' && entry.supersededAt === null && deadlineInstant(entry.due, timeZone) >= now.getTime());
  const current = all.filter((entry) => entry.standing === 'observed' && entry.supersededAt === null);
  const weaker = current.filter((entry) => entry.tentative);
  for (const reading of weaker) setAside.push({ reading, reason: 'weaker-reading' });

  // Use the best kind of evidence there is; anything lesser is shown beside it.
  const settled = current.filter((entry) => !entry.tentative);
  const tiers = [
    settled.filter((entry) => entry.role === 'due' && entry.due.confidence !== 'low'),
    settled.filter((entry) => entry.role === 'due' && entry.due.confidence === 'low'),
    settled.filter((entry) => entry.role === 'availability-end'),
  ];
  const tier = tiers.findIndex((entries) => entries.length > 0);
  for (const reading of tiers.slice(tier + 1).flat())
    setAside.push({ reading, reason: reading.role === 'due' ? 'ambiguous-format' : 'availability' });

  if (tier === -1) {
    // Nothing dated was read. The row may still carry text no parser could use.
    // A date still on the row was the student's and has been withdrawn.
    const withdrawn = task.due.iso !== null && all.some((entry) => entry.source === 'student');
    const due = withdrawn ? task.undatedDue ?? NO_DATE : task.due;
    const unreadable = due.iso === null && due.raw.trim() !== '';
    return {
      state: unreadable ? 'uncertain' : 'none',
      due, driver: null, groups: [], gap: null, midnightSlip: false, move: null,
      caveats: unreadable ? ['unreadable'] : [],
      doubts: unreadable ? ['unreadable'] : [],
      setAside, suggestions: offered, decidedByStudent: false, chosen: null,
    };
  }

  let live = tiers[tier]!;
  const followed = decision ? currentOf(decision.readingId, all) : null;
  const chosen = live.find((entry) => entry.id === followed?.id) ?? null;

  const outdated = live.filter((entry) => entry.id !== chosen?.id && isOutdated(entry, all, timeZone));
  // Setting everything aside would leave no date at all, which helps no one.
  if (outdated.length < live.length) {
    live = live.filter((entry) => !outdated.includes(entry));
    for (const reading of outdated) setAside.push({ reading, reason: 'outdated' });
  }
  const anchors = live.filter((entry) => isStructured(entry.source) || entry.source === 'student');
  live = live.filter((entry) => {
    if (entry.id === chosen?.id || isStructured(entry.source) || entry.source === 'student' || anchors.length === 0) return true;
    const near = anchors.some((anchor) => Math.abs(Date.parse(anchor.due.iso) - Date.parse(entry.due.iso)) <= OTHER_TERM_MS);
    if (!near) setAside.push({ reading: entry, reason: 'other-term' });
    return near;
  });

  if (decision && chosen) {
    const weighed = (entry: DatedReading) => entry.id === chosen.id || decision.basis.includes(entry.id);
    // The student chose between groups, so what they settled on is the group. An
    // unzoned time could be either of two stated ones; choosing it still leaves
    // the one shown apart from it overruled.
    const settledOn = group(live.filter(weighed), chosen.id, options)
      .find(({ readings: members }) => members.some((entry) => entry.id === chosen.id))!.readings;
    const considered = all.filter((entry) => decision.basis.includes(entry.id));
    live = live.filter((entry) => {
      if (settledOn.includes(entry)) return true;
      // Overruled if it was on screen when the student decided, or if it is an
      // LMS field repeating an LMS date they had already overruled. One that
      // could be that date in another zone is a new date until proven otherwise.
      const same = sameDeadline(entry, chosen, timeZone);
      const overruled =
        decision.basis.includes(entry.id) ||
        (isStructured(entry.source) && !restates(entry.due, chosen.due, timeZone) && considered.some((known) =>
          isStructured(known.source) && !(same && settledOn.includes(known)) && repeats(known.due, entry.due, timeZone)));
      if (!overruled && same) return true;
      if (overruled) setAside.push({ reading: entry, reason: 'overruled' });
      return !overruled;
    });
  }

  const groups = group(live, chosen?.id, options);
  // A possible match that repeats a date already in hand asks nothing useful.
  const suggestions = offered.filter((entry) =>
    !groups.some(({ lead }) => agree(lead.due, entry.due, timeZone) && !suppliesTime(lead.due, entry.due)));
  const leading = groups.find((entry) => !entry.passed) ?? groups.at(-1)!;
  const driver = leading.lead;
  const conflict = groups.length > 1;
  const found = findMove(leading.readings, all, options);
  let move: DeadlineMove | null = null;
  if (found) {
    const { seenAs, ...rest } = found;
    const acknowledged =
      (task.deadlineMoveSeenAt !== undefined && task.deadlineMoveSeenAt >= rest.noticedAt) ||
      Boolean(decision?.basis.some((id) => seenAs.includes(id))) ||
      now.getTime() - Date.parse(rest.noticedAt) > MOVE_NEWS_MS;
    move = { ...rest, acknowledged };
  }
  const caveats = caveatsFor(leading.readings, timeZone);
  if (weaker.some((entry) => !agree(entry.due, driver.due, timeZone) || suppliesTime(driver.due, entry.due))) caveats.push('weaker-reading');

  // Two sources giving the same time is agreement even if neither names a
  // zone; one source on its own is not. A bare date gives no time, so it says
  // nothing about whose clock the other source meant.
  const independent = new Set(leading.readings.filter((entry) => !entry.due.timeAssumed).map((entry) => entry.channel)).size;
  const doubts = caveats.filter((caveat) => caveat !== 'midnight' && !(caveat === 'no-zone' && independent > 1));

  const first = groups[0]!;
  const last = groups.at(-1)!;
  return {
    state: conflict ? 'conflict' : move && !move.acknowledged ? 'moved' : doubts.length > 0 ? 'uncertain' : 'agreed',
    due: driver.due,
    driver,
    groups,
    gap: conflict ? describeGap(first.lead.due, last.lead.due, timeZone) : null,
    midnightSlip: conflict && isStartOfDaySlip(first.lead.due, last.lead.due, timeZone),
    move,
    caveats,
    doubts,
    setAside,
    suggestions,
    decidedByStudent: chosen !== null && leading.readings.some((entry) => entry.id === chosen.id),
    chosen,
  };
}
