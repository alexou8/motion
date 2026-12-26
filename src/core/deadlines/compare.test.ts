import { describe, expect, it } from 'vitest';
import { parseDueDate } from '../parse/dueDate';
import { civilTime, endOfCivilDay, usableZone } from './civil';
import { describeGap, isDated, isStartOfDaySlip, relate } from './compare';

const TZ = 'America/Toronto';
const NOW = new Date('2025-10-01T12:00:00.000Z');
const due = (raw: string, zone = TZ) => {
  const parsed = parseDueDate(raw, NOW, zone);
  if (!isDated(parsed)) throw new Error(`Unparsed synthetic date: ${raw}`);
  return parsed;
};

describe('relate', () => {
  it.each([
    ['Due Oct 14, 2025 11:59 PM', 'Due 2025-10-15T03:59:00Z', 'same'],
    ['Due Oct 14, 2025', 'Due Oct 14, 2025 11:59 PM', 'same-day'],
    ['Due Oct 14, 2025', 'Due October 14, 2025', 'same'],
    ['Due Oct 14, 2025', 'Due Oct 15, 2025 12:00 AM', 'same-day'],
    ['Due Oct 14, 2025', 'Due Oct 15, 2025 12:01 AM', 'different'],
    ['Due Oct 14, 2025 11:59 PM', 'Due Oct 15, 2025 12:00 AM', 'midnight'],
    // Midnight on either page's clock: 04:00 UTC is 12:00 AM in Toronto.
    ['Due Oct 14, 2025 11:59 PM', 'Due 2025-10-15T04:00:00Z', 'midnight'],
    // A minute apart anywhere else is two times.
    ['Due Oct 14, 2025 5:00 PM', 'Due Oct 14, 2025 5:01 PM', 'different'],
    ['Due Oct 14, 2025 11:58 PM', 'Due Oct 14, 2025 11:59 PM', 'different'],
    ['Due Oct 15, 2025 12:00 AM', 'Due Oct 15, 2025 12:01 AM', 'different'],
    ['Due Oct 14, 2025 5:00 PM', 'Due 2025-10-14T21:01:00Z', 'different'],
    ['Due Oct 14, 2025 12:00 AM', 'Due Oct 14, 2025 11:59 PM', 'different'],
    ['Due Oct 14, 2025 5:00 PM', 'Due Oct 14, 2025 6:00 PM', 'different'],
    // 11 PM local with no stated zone, against the same clock face in UTC-3.
    ['Due Oct 14, 2025 11:00 PM', 'Due 2025-10-14T23:00:00-03:00', 'zone'],
    ['Due Oct 14, 2025 11:00 PM', 'Due 2025-10-14T12:00:00-04:00', 'different'],
  ])('%s vs %s is %s', (left, right, expected) => {
    expect(relate(due(left), due(right), TZ)).toBe(expected);
    expect(relate(due(right), due(left), TZ)).toBe(expected);
  });

  it('compares a date-only value in the zone it was read in, not the zone the student is in now', () => {
    const readInToronto = due('Due Oct 14, 2025');
    const exact = due('Due 2025-10-14T23:59:00-04:00');
    expect(relate(readInToronto, exact, 'Asia/Tokyo')).toBe('same-day');
  });

  it('names the start-of-day midnight slip', () => {
    const start = due('Due Oct 14, 2025 12:00 AM');
    const end = due('Due Oct 14, 2025 11:59 PM');
    expect(isStartOfDaySlip(start, end, TZ)).toBe(true);
    expect(isStartOfDaySlip(end, due('Due Oct 15, 2025 12:00 AM'), TZ)).toBe(false);
  });
});

describe('describeGap', () => {
  it.each([
    ['Due Oct 14, 2025 11:59 PM', 'Due Oct 21, 2025 11:59 PM', '7 days'],
    // Clocks go back on Nov 2, 2025: 25 elapsed hours, still one day.
    ['Due Nov 1, 2025 11:59 PM', 'Due Nov 2, 2025 11:59 PM', '1 day'],
    // Clocks go forward on Mar 8, 2026: 23 elapsed hours, still one day.
    ['Due Mar 7, 2026 11:59 PM', 'Due Mar 8, 2026 11:59 PM', '1 day'],
    ['Due Oct 14, 2025 5:00 PM', 'Due Oct 14, 2025 11:59 PM', '6 hours 59 minutes'],
    ['Due Oct 14, 2025 11:59 PM', 'Due Oct 15, 2025 5:00 PM', '17 hours 1 minute'],
    ['Due Oct 14, 2025', 'Due Oct 16, 2025 5:00 PM', '2 days'],
    // The same clock face two days apart in two zones is 44 hours for the student, not 2 days.
    ['Due Oct 14, 2025 11:59 PM', 'Due 2025-10-16T23:59:00Z', '44 hours'],
    ['Due Oct 14, 2025 11:59 PM', 'Due 2025-10-18T23:59:00Z', '3 days 20 hours'],
    // Two zones on the same clock are one zone.
    ['Due Oct 14, 2025 11:59 PM', 'Due 2025-10-21T23:59:00-04:00', '7 days'],
    // However a page writes UTC, or any other stated clock, the gap is the same.
    ['Due Oct 14, 2025 11:59 PM', 'Due 2025-10-18T23:59:00+00:00', '3 days 20 hours'],
    ['Due Oct 14, 2025 11:59 PM', 'Due Oct 18, 2025 11:59 PM UTC+0', '3 days 20 hours'],
    ['Due Oct 14, 2025 11:59 PM', 'Due Oct 18, 2025 11:59 PM PDT', '4 days 3 hours'],
    ['Due Oct 14, 2025 11:59 PM', 'Due 2025-10-18T23:59:00+05:30', '3 days 14 hours 30 minutes'],
    ['Due 2025-10-14T23:59:00+00:00', 'Due 2025-10-18T23:59:00Z', '4 days'],
    // EDT and EST are one clock that changed over in between, as are the unzoned time and EST.
    ['Due Oct 28, 2025 11:59 PM EDT', 'Due Nov 4, 2025 11:59 PM EST', '7 days'],
    ['Due Oct 28, 2025 11:59 PM', 'Due Nov 4, 2025 11:59 PM EST', '7 days'],
  ])('%s to %s is %s', (left, right, expected) => {
    expect(describeGap(due(left), due(right), TZ)).toBe(expected);
  });
});

it('does not split EDT and EST for a student in another zone', () => {
  expect(describeGap(due('Due Oct 28, 2025 11:59 PM EDT'), due('Due Nov 4, 2025 11:59 PM EST'), 'America/Vancouver')).toBe('7 days');
});

describe('civil time', () => {
  it('ends a day correctly when that day is 23 or 25 hours long', () => {
    for (const day of ['Mar 8, 2026', 'Nov 2, 2025', 'Oct 14, 2025']) {
      const end = endOfCivilDay(due(`Due ${day}`).iso, TZ);
      expect(civilTime(new Date(end).toISOString(), TZ).minute).toBe(23 * 60 + 59);
    }
  });

  it('falls back when a page states an abbreviation instead of an IANA zone', () => {
    expect(usableZone('EDT', TZ)).toBe(TZ);
    expect(usableZone('Not/AZone', TZ)).toBe(TZ);
    expect(usableZone('UTC', TZ)).toBe('UTC');
  });
});

describe('DST edges in the parser', () => {
  it('takes the first of two identical wall-clock times when clocks go back', () => {
    expect(due('Due Nov 2, 2025 1:30 AM').iso).toBe('2025-11-02T05:30:00.000Z');
    expect(due('Due Oct 26, 2025 2:30 AM', 'Europe/Berlin').iso).toBe('2025-10-26T00:30:00.000Z');
  });

  it('refuses a wall-clock time that never happens when clocks go forward', () => {
    expect(parseDueDate('Due Mar 8, 2026 2:30 AM', NOW, TZ).iso).toBeNull();
  });
});
