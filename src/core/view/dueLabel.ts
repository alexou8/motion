import type { DueDate } from '../domain';
import { civilTime, dayZone, endOfCivilDay } from '../deadlines/civil';

/**
 * Calendar-day labels must not depend on a rounded 24-hour duration. A date
 * with no time is not overdue until its day is over where it was written.
 */
export function relativeDue(iso: string | null, now: Date, timeZone: string, dateOnly = false, writtenIn?: string): string {
  if (!iso) return 'Date not parsed';
  const due = new Date(iso);
  const zone = dayZone({ timeAssumed: dateOnly, timeZone: writtenIn }, timeZone);
  let days = civilTime(iso, zone).day - civilTime(now.toISOString(), timeZone).day;
  const end = dateOnly ? endOfCivilDay(iso, zone) : due.getTime();
  if (dateOnly && days < 0 && end >= now.getTime()) days = 0;
  if (days === 0) return end < now.getTime() ? 'Overdue today' : 'Due today';
  if (days === 1) return 'Due tomorrow';
  if (days === -1) return 'Due yesterday';
  if (days > 1) return `Due in ${days} days`;
  return `${Math.abs(days)} days overdue`;
}

export function dueDateLabel(
  due: Pick<DueDate, 'iso' | 'timeAssumed'> & { timeZone?: string },
  timeZone: string,
): string {
  if (!due.iso) return 'an unparsed date';
  return new Intl.DateTimeFormat(undefined, {
    // A bare date is a day where it was written, not an instant to convert.
    timeZone: dayZone(due, timeZone),
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(due.timeAssumed ? {} : { hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }),
  }).format(new Date(due.iso));
}
