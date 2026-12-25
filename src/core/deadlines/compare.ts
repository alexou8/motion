import type { DueDate } from '../domain';
import { civilTime, usableZone } from './civil';

/**
 * How two stated dates relate.
 *
 * - `same`: the same instant, to the minute.
 * - `same-day`: one source gave only a date, and it is the other's day.
 * - `midnight`: 11:59 PM and the 12:00 AM one minute later, which is one
 *   deadline written two ways.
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
  return civilTime(due.iso, usableZone(due.timeZone, timeZone)).day;
}

export function relate(a: Dated, b: Dated, timeZone: string): DateRelation {
  if (a.timeAssumed && b.timeAssumed)
    return civilDayOf(a, timeZone) === civilDayOf(b, timeZone) ? 'same' : 'different';
  if (a.timeAssumed || b.timeAssumed) {
    const [dateOnly, exact] = a.timeAssumed ? [a, b] : [b, a];
    const zone = usableZone(dateOnly.timeZone, timeZone);
    const day = civilDayOf(dateOnly, timeZone);
    const at = civilTime(exact.iso, zone);
    // Midnight closing a day belongs to the day it closes.
    return at.day === day || (at.day === day + 1 && at.minute === 0) ? 'same-day' : 'different';
  }
  const gap = Math.abs(Date.parse(a.iso) - Date.parse(b.iso));
  if (gap < MINUTE) return 'same';
  if (gap === MINUTE) {
    const later = Date.parse(a.iso) > Date.parse(b.iso) ? a : b;
    return civilTime(later.iso, usableZone(later.timeZone, timeZone)).minute === 0 ? 'midnight' : 'same';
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
 * True for the pair instructors create by typing "midnight": 12:00 AM at the
 * *start* of a day against 11:59 PM at the end of it, almost a day apart.
 */
export function isStartOfDaySlip(a: Dated, b: Dated, timeZone: string): boolean {
  if (a.timeAssumed || b.timeAssumed) return false;
  const [first, second] = Date.parse(a.iso) <= Date.parse(b.iso) ? [a, b] : [b, a];
  const start = civilTime(first.iso, usableZone(first.timeZone, timeZone));
  const end = civilTime(second.iso, usableZone(second.timeZone, timeZone));
  return start.day === end.day && start.minute === 0 && end.minute >= 23 * 60;
}

const plural = (count: number, unit: string) => `${count} ${unit}${count === 1 ? '' : 's'}`;

/** "7 days", "6 hours 59 minutes". Calendar days, so DST never shows as an hour. */
export function describeGap(a: Dated, b: Dated, timeZone: string): string {
  const from = civilTime(a.iso, usableZone(a.timeZone, timeZone));
  const to = civilTime(b.iso, usableZone(b.timeZone, timeZone));
  const days = Math.abs(from.day - to.day);
  const elapsed = Math.round(Math.abs(Date.parse(a.iso) - Date.parse(b.iso)) / MINUTE);
  if (a.timeAssumed || b.timeAssumed || from.minute === to.minute || elapsed >= 48 * 60)
    return plural(days, 'day');
  if (elapsed >= 24 * 60) return 'more than a day';
  const hours = Math.floor(elapsed / 60);
  const minutes = elapsed % 60;
  return [hours ? plural(hours, 'hour') : '', minutes ? plural(minutes, 'minute') : '']
    .filter(Boolean)
    .join(' ');
}
