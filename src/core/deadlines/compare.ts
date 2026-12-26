import type { DueDate } from '../domain';
import { civilTime, statedClock } from './civil';

/**
 * How two stated dates relate.
 *
 * - `same`: the same instant, to the minute.
 * - `same-day`: one source gave only a date, and it is the other's day.
 * - `midnight`: 11:59 PM and the 12:00 AM one minute later, which is one
 *   deadline written two ways. A minute apart at any other time is `different`.
 * - `zone`: they differ by a few whole hours and exactly one states its zone,
 *   which is what one deadline read in two zones looks like.
 * - `different`: they cannot both be right.
 */
export type DateRelation = 'same' | 'same-day' | 'midnight' | 'zone' | 'different';

const MINUTE = 60_000;
/** Beyond this a zone mix-up stops being the likelier explanation. */
const MAX_ZONE_DRIFT_MINUTES = 180;

type Dated = DueDate & { iso: string };
export const isDated = (due: DueDate): due is Dated => due.iso !== null;

/** The calendar day a date-only value names, in the zone it was read in. */
export function civilDayOf(due: Dated, timeZone: string): number {
  return civilTime(due.iso, statedClock(due, timeZone)).day;
}

export function relate(a: Dated, b: Dated, timeZone: string): DateRelation {
  if (a.timeAssumed && b.timeAssumed)
    return civilDayOf(a, timeZone) === civilDayOf(b, timeZone) ? 'same' : 'different';
  if (a.timeAssumed || b.timeAssumed) {
    const [dateOnly, exact] = a.timeAssumed ? [a, b] : [b, a];
    const zone = statedClock(dateOnly, timeZone);
    const day = civilDayOf(dateOnly, timeZone);
    const at = civilTime(exact.iso, zone);
    // Midnight closing a day belongs to the day it closes.
    return at.day === day || (at.day === day + 1 && at.minute === 0) ? 'same-day' : 'different';
  }
  const gap = Math.abs(Date.parse(a.iso) - Date.parse(b.iso));
  if (gap < MINUTE) return 'same';
  if (gap === MINUTE) {
    const later = Date.parse(a.iso) > Date.parse(b.iso) ? a : b;
    // Midnight on the clock of either source, since one may be written in UTC.
    return [a, b].some((due) => civilTime(later.iso, statedClock(due, timeZone)).minute === 0) ? 'midnight' : 'different';
  }
  const oneStatesItsZone = (a.zoneEvidence === 'explicit') !== (b.zoneEvidence === 'explicit');
  const minutes = gap / MINUTE;
  if (oneStatesItsZone && minutes <= MAX_ZONE_DRIFT_MINUTES && minutes % 30 === 0) return 'zone';
  return 'different';
}

export function agree(a: Dated, b: Dated, timeZone: string): boolean {
  return relate(a, b, timeZone) !== 'different';
}

/**
 * Whether one date is the other in different words. Unlike `agree`, a gap that
 * only a zone could explain does not count: it says two dates may be one, not
 * that they are, and so cannot be carried from one date to the next.
 */
export function restates(a: Dated, b: Dated, timeZone: string): boolean {
  return agree(a, b, timeZone) && relate(a, b, timeZone) !== 'zone';
}

/**
 * Whether a date says something a known one left open: the time, where only the
 * day was given. The two agree, but the known one was never an answer to "by
 * when that day", so it cannot be used to dismiss the newer one.
 */
export const suppliesTime = (known: DueDate, said: DueDate): boolean => known.timeAssumed && !said.timeAssumed;

/** Whether a date adds nothing to a known one. */
export function repeats(known: Dated, said: Dated, timeZone: string): boolean {
  return restates(known, said, timeZone) && !suppliesTime(known, said);
}

/**
 * True for the pair instructors create by typing "midnight": 12:00 AM at the
 * *start* of a day against 11:59 PM at the end of it, almost a day apart.
 */
export function isStartOfDaySlip(a: Dated, b: Dated, timeZone: string): boolean {
  if (a.timeAssumed || b.timeAssumed) return false;
  const [first, second] = Date.parse(a.iso) <= Date.parse(b.iso) ? [a, b] : [b, a];
  const start = civilTime(first.iso, statedClock(first, timeZone));
  const end = civilTime(second.iso, statedClock(second, timeZone));
  return start.day === end.day && start.minute === 0 && end.minute >= 23 * 60;
}

const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? '' : 's'}`;

/**
 * Whether two dates were read off different clocks. Zones that agree at both
 * moments are one clock. So are two that are each as far from the student's own
 * clock when they apply, which is what EDT before a change and EST after it are.
 */
function differentClocks(a: Dated, b: Dated, timeZone: string): boolean {
  const [one, other] = [statedClock(a, timeZone), statedClock(b, timeZone)];
  if (![a.iso, b.iso].some((iso) => civilTime(iso, one).minute !== civilTime(iso, other).minute)) return false;
  const reading = (iso: string, zone: string) => {
    const { day, minute } = civilTime(iso, zone);
    return day * 24 * 60 + minute;
  };
  const ahead = (iso: string, zone: string) => reading(iso, zone) - reading(iso, timeZone);
  return ahead(a.iso, one) !== ahead(b.iso, other);
}

/**
 * "7 days", "6 hours 59 minutes". Calendar days on one clock, so DST never
 * shows as an hour. Across two clocks a calendar day means nothing, and the
 * student sees both dates on their own, so the time between them is stated.
 */
export function describeGap(a: Dated, b: Dated, timeZone: string): string {
  const from = civilTime(a.iso, statedClock(a, timeZone));
  const to = civilTime(b.iso, statedClock(b, timeZone));
  const days = Math.abs(from.day - to.day);
  const elapsed = Math.round(Math.abs(Date.parse(a.iso) - Date.parse(b.iso)) / MINUTE);
  if (!a.timeAssumed && !b.timeAssumed && differentClocks(a, b, timeZone)) {
    const whole = elapsed >= 48 * 60 ? Math.floor(elapsed / (24 * 60)) : 0;
    const rest = elapsed - whole * 24 * 60;
    return [
      [whole, 'day'], [Math.floor(rest / 60), 'hour'], [rest % 60, 'minute'],
    ].flatMap(([count, unit]) => (count ? [plural(Number(count), String(unit))] : [])).join(' ');
  }
  if (a.timeAssumed || b.timeAssumed || from.minute === to.minute || elapsed >= 48 * 60)
    return plural(days, 'day');
  if (elapsed >= 24 * 60) return 'more than a day';
  const hours = Math.floor(elapsed / 60);
  const minutes = elapsed % 60;
  return [hours ? plural(hours, 'hour') : '', minutes ? plural(minutes, 'minute') : '']
    .filter(Boolean)
    .join(' ');
}
