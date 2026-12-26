/**
 * Calendar arithmetic in a named zone.
 *
 * "One week later" is seven calendar days, not 168 hours: across a DST change
 * those differ by an hour, and a deadline tool that rounds the wrong way shows
 * the wrong day. Everything here works on wall-clock parts for that reason.
 */

import type { DueDate } from '../domain';
import { fixedOffsetOf } from '../parse/dueDate';

export interface CivilTime {
  /** Days since the epoch, as a calendar date with no zone attached. */
  day: number;
  /** Minutes after local midnight. */
  minute: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone);
  if (!found) {
    found = new Intl.DateTimeFormat('en-CA', {
      timeZone, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    });
    formatters.set(timeZone, found);
  }
  return found;
}

/**
 * The zone to use for a stored date. Pages can state an abbreviation or an
 * offset ("EDT", "UTC-04:00") that is not an IANA zone; those fall back.
 */
export function usableZone(timeZone: string | undefined, fallback: string): string {
  if (!timeZone || !(timeZone.includes('/') || timeZone === 'UTC')) return fallback;
  try {
    formatter(timeZone);
    return timeZone;
  } catch {
    return fallback;
  }
}

/** The zone whose calendar a date's day is read on. A bare date names a day where it was written, not where it is read. */
export const dayZone = (due: Pick<DueDate, 'timeAssumed' | 'timeZone'>, timeZone: string): string =>
  due.timeAssumed ? usableZone(due.timeZone, timeZone) : timeZone;

/**
 * The clock a date was written on, for comparing it with another. Unlike
 * `usableZone`, which picks a zone to show dates in, this keeps a stated offset
 * or abbreviation: "+00:00" is the same clock as "Z".
 */
export function statedClock(due: Pick<DueDate, 'timeZone'>, fallback: string): string {
  const minutes = due.timeZone === undefined ? null : fixedOffsetOf(due.timeZone);
  if (minutes === null) return usableZone(due.timeZone, fallback);
  if (minutes === 0) return 'UTC';
  const [hours, rest] = [Math.trunc(Math.abs(minutes) / 60), Math.abs(minutes) % 60];
  const two = (value: number) => String(value).padStart(2, '0');
  // `Etc/GMT` names count the other way. Offsets with minutes need Chrome 119.
  const zone = rest === 0 ? `Etc/GMT${minutes < 0 ? '+' : '-'}${hours}` : `${minutes < 0 ? '-' : '+'}${two(hours)}:${two(rest)}`;
  try {
    formatter(zone);
    return zone;
  } catch {
    return fallback;
  }
}

export function civilTime(iso: string, timeZone: string): CivilTime {
  const parts = formatter(timeZone).formatToParts(new Date(iso));
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
  return {
    day: Date.UTC(value('year'), value('month') - 1, value('day')) / 86_400_000,
    minute: value('hour') * 60 + value('minute'),
  };
}

/** The last instant at which `iso`'s calendar day is still today in `timeZone`. */
export function endOfCivilDay(iso: string, timeZone: string): number {
  const { day } = civilTime(iso, timeZone);
  // The next midnight is 23, 24 or 25 hours after this one, and some zones
  // skip midnight itself; stepping by the hour finds the boundary either way.
  let instant = Date.parse(iso);
  while (civilTime(new Date(instant + 3_600_000).toISOString(), timeZone).day === day) instant += 3_600_000;
  while (civilTime(new Date(instant + 60_000).toISOString(), timeZone).day === day) instant += 60_000;
  return instant;
}
