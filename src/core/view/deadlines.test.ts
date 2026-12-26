import { describe, expect, it } from 'vitest';
import type { CourseTask, DueDate } from '../domain';
import { applyReadings, dueFromStudent, resolveDeadline, type NewReading } from '../deadlines';
import { deadlineBuckets } from './deadlines';
import { groupByWeek } from './weeks';

const TZ = 'America/Toronto';
const NOW = new Date('2026-03-10T15:00:00.000Z'); // 10:00 EST (UTC-5) in Toronto, no DST yet

function due(overrides: Partial<DueDate>): DueDate {
  return {
    iso: null,
    raw: '',
    zoneEvidence: 'explicit',
    timeAssumed: false,
    confidence: 'high',
    ...overrides,
  };
}

function task(id: string, overrides: Partial<CourseTask> = {}): CourseTask {
  return {
    id,
    courseId: 'c1',
    title: id,
    kind: 'assignment',
    due: due({}),
    dueHistory: [],
    dueConflict: null,
    status: 'todo',
    weight: null,
    provenance: {
      sourceUrl: 'https://lms.example.com/a',
      pageTitle: '',
      platformId: 'd2l',
      pageType: 'assignment',
      capturedAt: NOW.toISOString(),
      extractionVersion: 1,
    },
    corrections: [],
    studentEdited: false,
    manual: false,
    archived: false,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...overrides,
  };
}

describe('a day with no time', () => {
  const NOON = new Date('2026-03-10T16:00:00.000Z'); // 12:00 in Toronto
  const setByStudent = (date: string, zone = TZ) => {
    const due = dueFromStudent(date, null, { now: NOON, timeZone: zone })!;
    return resolveDeadline(task('own-date'), { kind: 'correct', due, seen: [] }, { now: NOON, timeZone: zone })!;
  };
  /** The list a task is in here, and in the Week view. */
  const placed = (item: CourseTask, now: Date, zone = TZ) => [
    Object.entries(deadlineBuckets([item], now, zone)).find(([, list]) => list.length > 0)?.[0] ?? null,
    groupByWeek([item], now, zone)[0]?.key ?? null,
  ];

  it('lasts until its day is over', () => {
    expect(placed(setByStudent('2026-03-10'), NOON)).toEqual(['today', 'thisWeek']);
    expect(placed(setByStudent('2026-03-10'), new Date('2026-03-11T03:59:00.000Z'))).toEqual(['today', 'thisWeek']);
    expect(placed(setByStudent('2026-03-10'), new Date('2026-03-11T04:01:00.000Z'))).toEqual(['overdue', 'overdue']);
    expect(placed(setByStudent('2026-03-09'), NOON)).toEqual(['overdue', 'overdue']);
    expect(placed(setByStudent('2026-03-11'), NOON)).toEqual(['upcoming', 'thisWeek']);
  });

  it('is counted in the zone it was written in', () => {
    // March 10 in Toronto starts on the evening of March 9 in Vancouver, and ends at 9 PM there on the 10th.
    const away = 'America/Vancouver';
    expect(placed(setByStudent('2026-03-10'), NOON, away)).toEqual(['today', 'thisWeek']);
    expect(placed(setByStudent('2026-03-10'), new Date('2026-03-11T04:01:00.000Z'), away)).toEqual(['overdue', 'overdue']);
    expect(placed(setByStudent('2026-03-11'), NOON, away)[0]).toBe('upcoming');
  });

  it('stays in Today while its day goes on somewhere behind the student', () => {
    // 1 AM on the 11th in Toronto is still the 10th in Vancouver.
    const item = setByStudent('2026-03-10', 'America/Vancouver');
    expect(placed(item, new Date('2026-03-11T05:00:00.000Z'))).toEqual(['today', 'thisWeek']);
  });
});

describe('deadlineBuckets', () => {
  it('marks an elapsed deadline earlier today as overdue', () => {
    const past = task('past-today', { due: due({ iso: '2026-03-10T14:59:00.000Z' }) });
    const buckets = deadlineBuckets([past], NOW, TZ);
    expect(buckets.overdue.map((item) => item.id)).toEqual(['past-today']);
    expect(buckets.today).toHaveLength(0);
  });

  it('keeps next-day deadlines out of Today on the spring DST transition', () => {
    const nextDay = task('synthetic-monday', { due: due({ iso: '2026-03-09T04:30:00.000Z' }) });
    const buckets = deadlineBuckets([nextDay], new Date('2026-03-08T05:30:00.000Z'), TZ);
    expect(buckets.upcoming.map((item) => item.id)).toEqual(['synthetic-monday']);
    expect(buckets.today).toHaveLength(0);
  });
  it('places a task due today (Toronto) in today, not overdue/upcoming', () => {
    // 2026-03-10 23:30 UTC = 18:30 EST — still "today" in Toronto.
    const t = task('t-today', { due: due({ iso: '2026-03-10T23:30:00.000Z' }) });
    const buckets = deadlineBuckets([t], NOW, TZ);
    expect(buckets.today.map((x) => x.id)).toEqual(['t-today']);
    expect(buckets.overdue).toHaveLength(0);
    expect(buckets.upcoming).toHaveLength(0);
  });

  it('a task due just after Toronto midnight is tomorrow, in upcoming not today', () => {
    // Toronto is in EDT (UTC-4) in March; midnight starting 2026-03-11 local
    // is 2026-03-11T04:00:00Z. One minute after that is "tomorrow", i.e. upcoming.
    const t = task('t-after-midnight', { due: due({ iso: '2026-03-11T04:01:00.000Z' }) });
    const buckets = deadlineBuckets([t], NOW, TZ);
    expect(buckets.today).toHaveLength(0);
    expect(buckets.upcoming.map((x) => x.id)).toEqual(['t-after-midnight']);
  });

  it('a task due one minute before Toronto midnight is still today', () => {
    const t = task('t-before-midnight', { due: due({ iso: '2026-03-11T03:59:00.000Z' }) });
    const buckets = deadlineBuckets([t], NOW, TZ);
    expect(buckets.today.map((x) => x.id)).toEqual(['t-before-midnight']);
    expect(buckets.upcoming).toHaveLength(0);
  });

  it('places a past-due, not-submitted task in overdue', () => {
    const t = task('t-overdue', { due: due({ iso: '2026-03-09T12:00:00.000Z' }) });
    const buckets = deadlineBuckets([t], NOW, TZ);
    expect(buckets.overdue.map((x) => x.id)).toEqual(['t-overdue']);
  });

  it('excludes submitted/graded/archived tasks from overdue', () => {
    const submitted = task('t-submitted', {
      due: due({ iso: '2026-03-09T12:00:00.000Z' }),
      status: 'submitted',
    });
    const graded = task('t-graded', {
      due: due({ iso: '2026-03-09T12:00:00.000Z' }),
      status: 'graded',
    });
    const archived = task('t-archived', {
      due: due({ iso: '2026-03-09T12:00:00.000Z' }),
      archived: true,
      status: 'archived',
    });
    const buckets = deadlineBuckets([submitted, graded, archived], NOW, TZ);
    expect(buckets.overdue).toHaveLength(0);
    expect(buckets.needsReview).toHaveLength(0);
    expect(buckets.today).toHaveLength(0);
    expect(buckets.upcoming).toHaveLength(0);
  });

  it('places a task within the next 7 days (excluding today) in upcoming', () => {
    const t = task('t-upcoming', { due: due({ iso: '2026-03-15T12:00:00.000Z' }) });
    const buckets = deadlineBuckets([t], NOW, TZ);
    expect(buckets.upcoming.map((x) => x.id)).toEqual(['t-upcoming']);
  });

  it('excludes a task more than 7 days out', () => {
    const t = task('t-far', { due: due({ iso: '2026-04-01T12:00:00.000Z' }) });
    const buckets = deadlineBuckets([t], NOW, TZ);
    expect(buckets.upcoming).toHaveLength(0);
    expect(buckets.overdue).toHaveLength(0);
    expect(buckets.today).toHaveLength(0);
  });

  it('flags null iso, low/medium confidence, timeAssumed, and assumed zone as needs review', () => {
    const nullIso = task('t-null', { due: due({ iso: null }) });
    const lowConfidence = task('t-low', {
      due: due({ iso: '2026-03-15T12:00:00.000Z', confidence: 'low' }),
    });
    const timeAssumed = task('t-time-assumed', {
      due: due({ iso: '2026-03-15T12:00:00.000Z', timeAssumed: true }),
    });
    const assumedZone = task('t-zone-assumed', {
      due: due({ iso: '2026-03-15T12:00:00.000Z', zoneEvidence: 'assumed-local' }),
    });
    const buckets = deadlineBuckets([nullIso, lowConfidence, timeAssumed, assumedZone], NOW, TZ);
    expect(buckets.needsReview.map((x) => x.id).sort()).toEqual(
      ['t-low', 't-null', 't-time-assumed', 't-zone-assumed'].sort(),
    );
    expect(buckets.upcoming).toHaveLength(0);
  });

  describe('follows what the sources together say', () => {
    const said = (channel: 'assignment-page' | 'calendar', iso: string, zoneEvidence: DueDate['zoneEvidence'] = 'assumed-local'): NewReading => ({
      source: channel, channel, role: 'due', standing: 'observed', provenance: task('p').provenance,
      due: due({ iso, raw: 'Due Mar 15, 2026 8:00 AM', zoneEvidence, lastObservedAt: NOW.toISOString() }),
    });
    const heard = (...readings: NewReading[]) => applyReadings(task('t', { deadlineReadings: [] }), readings, { now: NOW, timeZone: TZ });
    const MAR_15 = '2026-03-15T12:00:00.000Z';

    it('two that give the same time need no review, one alone does', () => {
      const both = deadlineBuckets([heard(said('assignment-page', MAR_15), said('calendar', MAR_15))], NOW, TZ);
      expect(both.needsReview).toEqual([]);
      expect(both.upcoming).toHaveLength(1);
      expect(deadlineBuckets([heard(said('calendar', MAR_15))], NOW, TZ).needsReview).toHaveLength(1);
    });

    it('two that disagree need review, however sure each one is, until long after both have passed', () => {
      const split = heard(said('assignment-page', MAR_15, 'explicit'), said('calendar', '2026-03-13T12:00:00.000Z', 'explicit'));
      expect(deadlineBuckets([split], NOW, TZ).needsReview).toHaveLength(1);
      const later = deadlineBuckets([split], new Date('2026-03-30T12:00:00.000Z'), TZ);
      expect(later.needsReview).toEqual([]);
      expect(later.overdue).toHaveLength(1);
    });
  });

  it('a confirmed correction with explicit zone/time is never needs-review', () => {
    const t = task('t-confirmed', {
      due: due({
        iso: '2026-03-15T12:00:00.000Z',
        confidence: 'confirmed',
        zoneEvidence: 'explicit',
      }),
    });
    const buckets = deadlineBuckets([t], NOW, TZ);
    expect(buckets.needsReview).toHaveLength(0);
    expect(buckets.upcoming.map((x) => x.id)).toEqual(['t-confirmed']);
  });
});
