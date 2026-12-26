import { describe, expect, it } from 'vitest';
import { parseDueDate } from '../parse/dueDate';
import { courseTaskSchema, MAX_DEADLINE_READINGS, type CourseTask, type DeadlineSource } from '../domain';
import { applyReadings, dueFromStudent, mergeDeadline, openReadingIds, resolveDeadline, withCurrentDue } from './apply';
import { reminderTargets } from './reminders';
import { channelFor, ledgerFromLegacy, recordReadings, type NewReading } from './ledger';
import { reconcileDeadline } from './verdict';
import { taskNeedsReview } from '../view/deadlines';

// Synthetic course data throughout. No real course, person or identifier.
const ZONE = 'America/Toronto';
const SEP_1 = '2026-09-01T12:00:00.000Z';
const SEP_5 = '2026-09-05T12:00:00.000Z';
const SEP_8 = '2026-09-08T12:00:00.000Z';
const at = (now: string) => ({ now: new Date(now), timeZone: ZONE });

const PAGE_TYPE: Record<DeadlineSource, string> = {
  'assignment-page': 'assignment', calendar: 'calendar', content: 'content-topic', announcement: 'announcements', student: 'assignment',
};

function read(source: DeadlineSource, raw: string, observedAt: string, extra: Partial<NewReading> = {}): NewReading {
  const sourceUrl = `https://learn.example.edu/d2l/${PAGE_TYPE[source]}`;
  return {
    source,
    channel: channelFor(source, sourceUrl),
    role: 'due',
    standing: 'observed',
    due: { ...parseDueDate(raw, new Date(observedAt), ZONE), lastObservedAt: observedAt },
    provenance: {
      sourceUrl, pageTitle: 'Synthetic page', platformId: 'd2l', pageType: PAGE_TYPE[source], capturedAt: observedAt, extractionVersion: 2,
    },
    ...extra,
  };
}

function blank(overrides: Partial<CourseTask> = {}): CourseTask {
  return courseTaskSchema.parse({
    id: 'd2l:1:assignment:1', courseId: 'd2l:1', title: 'Synthetic lab report', kind: 'assignment',
    due: { iso: null, raw: '', zoneEvidence: 'none', timeAssumed: false, confidence: 'low' },
    provenance: read('assignment-page', '', SEP_1).provenance,
    deadlineReadings: [], createdAt: SEP_1, updatedAt: SEP_1, ...overrides,
  });
}

/** Applies each visit in turn, the way pages are actually opened. */
function visits(...readings: NewReading[]): CourseTask {
  return readings.reduce((task, reading) => applyReadings(task, [reading], at(reading.due.lastObservedAt!)), blank());
}

const correct = (task: CourseTask, raw: string, now: string) =>
  resolveDeadline(task, { kind: 'correct', due: parseDueDate(raw, new Date(now), ZONE), seen: openReadingIds(task.deadlineReadings!) }, at(now))!;

const OCT_14 = '2026-10-15T03:59:00.000Z';
const OCT_21 = '2026-10-22T03:59:00.000Z';

describe('agreement', () => {
  it('has nothing to say without a date', () => {
    expect(reconcileDeadline(blank(), at(SEP_1)).state).toBe('none');
  });

  it('agrees when two sources give the same time', () => {
    const verdict = reconcileDeadline(visits(
      read('assignment-page', 'Due Oct 14, 2026 11:59 PM', SEP_1),
      read('calendar', 'Due October 14, 2026 11:59 PM', SEP_5),
    ), at(SEP_5));
    expect(verdict.state).toBe('agreed');
    expect(verdict.groups).toHaveLength(1);
    expect(verdict.groups[0]?.readings).toHaveLength(2);
  });

  it('treats 11:59 PM and the midnight one minute later as one deadline', () => {
    const verdict = reconcileDeadline(visits(
      read('assignment-page', 'Due Oct 14, 2026 11:59 PM', SEP_1),
      read('calendar', 'Due Oct 15, 2026 12:00 AM', SEP_1),
    ), at(SEP_5));
    expect(verdict.state).toBe('agreed');
    expect(verdict.due.iso).toBe(OCT_14);
  });

  it('lets a bare date agree with a time on that day, and uses the time, without vouching for its zone', () => {
    const verdict = reconcileDeadline(visits(
      read('content', 'due October 14, 2026', SEP_1),
      read('assignment-page', 'Due Oct 14, 2026 5:00 PM', SEP_1),
    ), at(SEP_5));
    expect(verdict.groups).toHaveLength(1);
    expect(verdict.due.iso).toBe('2026-10-14T21:00:00.000Z');
    // Nobody else gave 5:00 PM, so nobody has settled whose 5:00 PM it is.
    expect(verdict).toMatchObject({ state: 'uncertain', caveats: ['no-zone'] });
  });

  it.each([
    ['a second source gives the same time', 'Due Oct 14, 2026 5:00 PM'],
    ['the time names its zone', null],
  ])('calls a bare date and a time agreed once %s', (_what, second) => {
    const verdict = reconcileDeadline(visits(
      read('content', 'due October 14, 2026', SEP_1),
      read('assignment-page', `Due Oct 14, 2026 5:00 PM${second ? '' : ' America/Toronto'}`, SEP_1),
      ...(second ? [read('calendar', second, SEP_1)] : []),
    ), at(SEP_5));
    expect(verdict).toMatchObject({ state: 'agreed', due: { iso: '2026-10-14T21:00:00.000Z' } });
  });

  it('does not let a bare date hide two different times on the same day', () => {
    const verdict = reconcileDeadline(visits(
      read('content', 'due October 14, 2026', SEP_1),
      read('assignment-page', 'Due Oct 14, 2026 5:00 PM', SEP_1),
      read('calendar', 'Due Oct 14, 2026 11:59 PM', SEP_1),
    ), at(SEP_5));
    expect(verdict.state).toBe('conflict');
    expect(verdict.gap).toBe('6 hours 59 minutes');
  });
});

describe('conflict', () => {
  const conflicted = () => visits(
    read('assignment-page', 'Due Oct 21, 2026 11:59 PM', SEP_1),
    read('announcement', 'due October 14, 2026 at 11:59 PM', SEP_5),
  );

  it('names both dates, how far apart they are, and plans on the earlier', () => {
    const verdict = reconcileDeadline(conflicted(), at(SEP_5));
    expect(verdict.state).toBe('conflict');
    expect(verdict.gap).toBe('7 days');
    expect(verdict.groups.map((group) => group.lead.source)).toEqual(['announcement', 'assignment-page']);
    expect(verdict.due.iso).toBe(OCT_14);
  });

  it('moves on to the later date once the earlier one has passed', () => {
    const verdict = reconcileDeadline(conflicted(), at('2026-10-16T12:00:00.000Z'));
    expect(verdict.state).toBe('conflict');
    expect(verdict.due.iso).toBe(OCT_21);
    expect(withCurrentDue(conflicted(), at('2026-10-16T12:00:00.000Z')).due.iso).toBe(OCT_21);
  });

  it('counts calendar days across a clock change', () => {
    const verdict = reconcileDeadline(visits(
      read('assignment-page', 'Due Oct 28, 2026 11:59 PM', SEP_1),
      read('calendar', 'Due Nov 4, 2026 11:59 PM', SEP_1),
    ), at(SEP_5));
    expect(verdict.gap).toBe('7 days');
  });

  it('recognises 12:00 AM against 11:59 PM on the same date', () => {
    const verdict = reconcileDeadline(visits(
      read('assignment-page', 'Due Oct 14, 2026 12:00 AM', SEP_1),
      read('calendar', 'Due Oct 14, 2026 11:59 PM', SEP_1),
    ), at(SEP_5));
    expect(verdict).toMatchObject({ state: 'conflict', midnightSlip: true });
    expect(verdict.due.iso).toBe('2026-10-14T04:00:00.000Z');
  });

  it('gives the same verdict whatever order the pages were opened in', () => {
    const readings = [
      read('assignment-page', 'Due Oct 21, 2026 11:59 PM', SEP_1),
      read('announcement', 'due October 14, 2026 at 11:59 PM', SEP_1),
      read('calendar', 'Due Oct 21, 2026 11:59 PM', SEP_1),
    ];
    const verdicts = [readings, [...readings].reverse()].map((order) => reconcileDeadline(visits(...order), at(SEP_5)));
    const shape = verdicts.map((verdict) => ({
      state: verdict.state, due: verdict.due.iso, groups: verdict.groups.map((group) => group.readings.map((entry) => entry.source).sort()),
    }));
    expect(shape[0]).toEqual(shape[1]);
  });

  it('does not let one unzoned time vouch for two stated times that disagree', () => {
    // 10:00 with no zone could be either of the others. They cannot be each other.
    const said = [
      read('assignment-page', 'Due Oct 16, 2026 6:00 AM', SEP_1),
      read('calendar', 'Due 2026-10-16T11:00:00Z', SEP_1),
      read('announcement', 'due 2026-10-16T12:00:00Z', SEP_1),
    ];
    for (const order of [[0, 1, 2], [2, 1, 0], [1, 2, 0]]) {
      const verdict = reconcileDeadline(visits(...order.map((index) => said[index]!)), at(SEP_5));
      expect(verdict).toMatchObject({ state: 'conflict', due: { iso: '2026-10-16T10:00:00.000Z' } });
      expect(verdict.groups.flatMap((group) => group.readings)).toHaveLength(3);
    }
  });

  it('keeps last term’s syllabus out of it, and says so', () => {
    const verdict = reconcileDeadline(visits(
      read('assignment-page', 'Due Oct 14, 2026 11:59 PM', SEP_1),
      read('content', 'due October 15, 2025', SEP_1),
    ), at(SEP_5));
    expect(verdict.state).not.toBe('conflict');
    expect(verdict.setAside).toMatchObject([{ reason: 'other-term', reading: { source: 'content' } }]);
  });

  it('never compares an availability window with a deadline', () => {
    const verdict = reconcileDeadline(visits(
      read('assignment-page', 'Due Oct 14, 2026 11:59 PM', SEP_1),
      read('calendar', 'Available until Oct 30, 2026 11:59 PM', SEP_1, { role: 'availability-end' }),
    ), at(SEP_5));
    expect(verdict.state).not.toBe('conflict');
    expect(verdict.setAside).toMatchObject([{ reason: 'availability' }]);
  });
});

describe('moved', () => {
  const moved = () => visits(
    read('assignment-page', 'Due Oct 14, 2026 11:59 PM', SEP_1),
    read('assignment-page', 'Due Oct 21, 2026 11:59 PM', SEP_8),
  );

  it('reports the old date, the new date and when it was noticed', () => {
    const verdict = reconcileDeadline(moved(), at(SEP_8));
    expect(verdict.state).toBe('moved');
    expect(verdict.move).toMatchObject({
      from: { due: { iso: OCT_14 } }, to: { due: { iso: OCT_21 } }, noticedAt: SEP_8, direction: 'later', gap: '7 days',
    });
    expect(verdict.due.iso).toBe(OCT_21);
  });

  it('is quiet once acknowledged, and speaks again on the next move', () => {
    const seen = resolveDeadline(moved(), { kind: 'acknowledge-move', readingId: reconcileDeadline(moved(), at(SEP_8)).move!.to.id }, at(SEP_8))!;
    expect(reconcileDeadline(seen, at(SEP_8)).state).not.toBe('moved');
    const again = applyReadings(seen, [read('assignment-page', 'Due Oct 12, 2026 11:59 PM', '2026-09-10T12:00:00.000Z')], at('2026-09-10T12:00:00.000Z'));
    expect(reconcileDeadline(again, at('2026-09-10T12:00:00.000Z'))).toMatchObject({ state: 'moved', move: { direction: 'earlier' } });
  });

  it('does not call a calendar nobody reopened a contradiction', () => {
    const task = visits(
      read('assignment-page', 'Due Oct 14, 2026 11:59 PM', SEP_1),
      read('calendar', 'Due Oct 14, 2026 11:59 PM', SEP_1),
      read('assignment-page', 'Due Oct 21, 2026 11:59 PM', SEP_5),
    );
    const verdict = reconcileDeadline(task, at(SEP_5));
    expect(verdict.state).toBe('moved');
    expect(verdict.setAside).toMatchObject([{ reason: 'outdated', reading: { source: 'calendar' } }]);

    const reread = applyReadings(task, [read('calendar', 'Due Oct 14, 2026 11:59 PM', SEP_8)], at(SEP_8));
    expect(reconcileDeadline(reread, at(SEP_8)).state).toBe('conflict');
  });

  it('does not report new wording, or a list row without the time, as a move', () => {
    const task = visits(
      read('assignment-page', 'Due Oct 14, 2026 11:59 PM', SEP_1),
      read('assignment-page', 'Due October 14, 2026', SEP_5),
    );
    expect(task.deadlineReadings).toHaveLength(1);
    expect(reconcileDeadline(task, at(SEP_5))).toMatchObject({ move: null, due: { iso: OCT_14, timeAssumed: false } });
  });

  it('ignores an older tab reporting late', () => {
    const task = visits(
      read('assignment-page', 'Due Oct 21, 2026 11:59 PM', SEP_8),
      read('assignment-page', 'Due Oct 14, 2026 11:59 PM', SEP_1),
    );
    expect(reconcileDeadline(task, at(SEP_8)).due.iso).toBe(OCT_21);
    expect(task.deadlineReadings).toHaveLength(1);
  });
});

describe('uncertain', () => {
  it.each([
    ['a date with no time', 'Due October 14, 2026', 'date-only'],
    ['a time with no zone', 'Due Oct 14, 2026 11:59 PM', 'no-zone'],
    ['a year Motion filled in', 'Due Oct 14', 'year-inferred'],
    ['day and month that could be swapped', 'Due 10/11/2026 11:59 PM', 'ambiguous-format'],
  ])('says so for %s', (_name, raw, caveat) => {
    const verdict = reconcileDeadline(visits(read('assignment-page', raw, SEP_1)), at(SEP_1));
    expect(verdict.state).toBe('uncertain');
    expect(verdict.caveats).toContain(caveat);
  });

  it('is settled by a stated zone', () => {
    const verdict = reconcileDeadline(visits(read('assignment-page', 'Due Oct 14, 2026 11:59 PM America/Toronto', SEP_1)), at(SEP_1));
    expect(verdict).toMatchObject({ state: 'agreed', caveats: [] });
  });

  it('reports text it could not read as a date', () => {
    const task = mergeDeadline(blank(), blank({ due: { iso: null, raw: 'Due in week five', zoneEvidence: 'none', timeAssumed: false, confidence: 'low' } }), at(SEP_1));
    expect(reconcileDeadline(task, at(SEP_1))).toMatchObject({ state: 'uncertain', caveats: ['unreadable'] });
  });

  it('shows a less certain later reading without applying it', () => {
    const verdict = reconcileDeadline(visits(
      read('assignment-page', 'Due Oct 14, 2026 11:59 PM', SEP_1),
      read('assignment-page', 'Due Oct 21 11:59 PM', SEP_5),
    ), at(SEP_5));
    expect(verdict.state).toBe('uncertain');
    expect(verdict.due.iso).toBe(OCT_14);
    expect(verdict.setAside).toMatchObject([{ reason: 'weaker-reading' }]);
  });

  it('keeps a bare date alive until the end of its day', () => {
    const task = visits(
      read('content', 'due October 14, 2026', SEP_1),
      read('assignment-page', 'Due Oct 21, 2026 11:59 PM', SEP_1),
    );
    expect(reconcileDeadline(task, at('2026-10-14T22:00:00.000Z')).due.timeAssumed).toBe(true);
    expect(reconcileDeadline(task, at('2026-10-15T04:30:00.000Z')).due.iso).toBe(OCT_21);
  });
});

describe('the student decides', () => {
  const conflicted = () => visits(
    read('assignment-page', 'Due Oct 21, 2026 11:59 PM', SEP_1),
    read('announcement', 'due October 14, 2026 at 11:59 PM', SEP_1),
  );
  const choose = (task: CourseTask, source: DeadlineSource, now = SEP_5) =>
    resolveDeadline(task, { kind: 'use-source', readingId: task.deadlineReadings!.find((entry) => entry.source === source && !entry.supersededAt)!.id, seen: openReadingIds(task.deadlineReadings!) }, at(now))!;

  it('settles on the chosen source and survives rescans', () => {
    let task = choose(conflicted(), 'assignment-page');
    task = applyReadings(task, [read('assignment-page', 'Due Oct 21, 2026 11:59 PM', SEP_8)], at(SEP_8));
    task = applyReadings(task, [read('announcement', 'due October 14, 2026 at 11:59 PM', SEP_8)], at(SEP_8));
    const verdict = reconcileDeadline(task, at(SEP_8));
    expect(verdict.state).not.toBe('conflict');
    expect(verdict.due.iso).toBe(OCT_21);
    expect(verdict.decidedByStudent).toBe(true);
    expect(verdict.setAside).toMatchObject([{ reason: 'overruled', reading: { source: 'announcement' } }]);
  });

  it('follows the chosen source when it moves, and says it moved', () => {
    const task = applyReadings(choose(conflicted(), 'assignment-page'), [read('assignment-page', 'Due Oct 28, 2026 11:59 PM', SEP_8)], at(SEP_8));
    expect(reconcileDeadline(task, at(SEP_8))).toMatchObject({ state: 'moved', due: { iso: '2026-10-29T03:59:00.000Z' } });
  });

  it('reopens when another source says something new', () => {
    const task = applyReadings(choose(conflicted(), 'assignment-page'), [read('calendar', 'Due Oct 9, 2026 11:59 PM', SEP_8)], at(SEP_8));
    expect(reconcileDeadline(task, at(SEP_8))).toMatchObject({ state: 'conflict', due: { iso: '2026-10-10T03:59:00.000Z' } });
  });

  it('keeps a correction through rescans of the date it corrected', () => {
    let task = correct(conflicted(), 'Oct 16, 2026 5:00 PM', SEP_5);
    task = applyReadings(task, [read('assignment-page', 'Due Oct 21, 2026 11:59 PM', SEP_8)], at(SEP_8));
    // The calendar repeating the date already overruled is not news either.
    task = applyReadings(task, [read('calendar', 'Due Oct 21, 2026 11:59 PM', SEP_8)], at(SEP_8));
    const verdict = reconcileDeadline(task, at(SEP_8));
    expect(verdict).toMatchObject({ state: 'agreed', decidedByStudent: true, due: { iso: '2026-10-16T21:00:00.000Z', confidence: 'confirmed' } });
  });

  it('never lets a correction hide a later instructor change', () => {
    const task = applyReadings(correct(conflicted(), 'Oct 16, 2026 5:00 PM', SEP_5), [read('assignment-page', 'Due Oct 12, 2026 11:59 PM', SEP_8)], at(SEP_8));
    const verdict = reconcileDeadline(task, at(SEP_8));
    expect(verdict.state).toBe('conflict');
    expect(verdict.due.iso).toBe('2026-10-13T03:59:00.000Z');
    expect(task.dueConflict?.observed.iso).toBe('2026-10-13T03:59:00.000Z');
  });

  it('uses a correction that is only an hour or two from what the page says', () => {
    // The page names no zone and the student's date does, which between two
    // course sources would look like one deadline written in two zones.
    let task = correct(visits(read('assignment-page', 'Due Oct 16, 2026 5:00 PM', SEP_1)), '2026-10-16T22:00:00.000Z', SEP_5);
    expect(reconcileDeadline(task, at(SEP_5))).toMatchObject({
      state: 'agreed', decidedByStudent: true, due: { iso: '2026-10-16T22:00:00.000Z' }, setAside: [{ reason: 'overruled' }],
    });
    expect(reminderTargets(task, ZONE).map((target) => target.task.due.iso)).toEqual(['2026-10-16T22:00:00.000Z']);
    // The same page moving the time by as little is still a change to report.
    task = applyReadings(task, [read('assignment-page', 'Due Oct 16, 2026 4:00 PM', SEP_8)], at(SEP_8));
    expect(reconcileDeadline(task, at(SEP_8))).toMatchObject({ state: 'conflict', due: { iso: '2026-10-16T20:00:00.000Z' } });
  });

  it('does not take a new LMS date for the overruled one because a zone could explain it', () => {
    const overruled = correct(visits(read('assignment-page', 'Due Oct 16, 2026 5:00 PM', SEP_1)), 'Oct 16, 2026 7:00 PM', SEP_5);
    // 4:00 PM in Toronto, with its zone stated: an hour from the date the student replaced.
    const task = applyReadings(overruled, [read('calendar', 'Due 2026-10-16T20:00:00Z', SEP_8)], at(SEP_8));
    expect(reconcileDeadline(task, at(SEP_8))).toMatchObject({ state: 'conflict', due: { iso: '2026-10-16T20:00:00.000Z' } });
    // The overruled date itself, repeated with a zone, is still not news.
    const repeated = applyReadings(overruled, [read('calendar', 'Due 2026-10-16T21:00:00Z', SEP_8)], at(SEP_8));
    expect(reconcileDeadline(repeated, at(SEP_8))).toMatchObject({ state: 'agreed', decidedByStudent: true });
  });

  it('leads with the chosen source when another says the same time in another zone', () => {
    const task = visits(
      read('assignment-page', 'Due Oct 16, 2026 5:00 PM', SEP_1),
      read('announcement', 'due 2026-10-16T22:00:00Z', SEP_1),
    );
    expect(reconcileDeadline(task, at(SEP_5)).due.iso).toBe('2026-10-16T21:00:00.000Z');
    expect(reconcileDeadline(choose(task, 'announcement'), at(SEP_5)).due.iso).toBe('2026-10-16T22:00:00.000Z');
  });

  describe('between an unzoned time and two stated ones it could each be', () => {
    const three = () => visits(
      read('assignment-page', 'Due Oct 16, 2026 6:00 AM', SEP_1),
      read('calendar', 'Due 2026-10-16T12:00:00Z', SEP_1),
      read('announcement', 'due 2026-10-16T11:00:00Z', SEP_1),
    );

    it.each<[DeadlineSource, string, DeadlineSource[]]>([
      ['assignment-page', '2026-10-16T10:00:00.000Z', ['calendar']],
      ['calendar', '2026-10-16T12:00:00.000Z', ['announcement']],
      ['announcement', '2026-10-16T11:00:00.000Z', ['calendar']],
    ])('settles the question when the student picks the %s', (source, iso, overruled) => {
      const verdict = reconcileDeadline(choose(three(), source), at(SEP_5));
      expect(verdict.groups).toHaveLength(1);
      expect(verdict).toMatchObject({ decidedByStudent: true, due: { iso } });
      expect(verdict.state).not.toBe('conflict');
      expect(verdict.setAside.map(({ reading, reason }) => [reading.source, reason])).toEqual(overruled.map((name) => [name, 'overruled']));
    });

    it('is asked again only when the course says something new', () => {
      const decided = choose(three(), 'assignment-page');
      const repeated = applyReadings(decided, [read('calendar', 'Due 2026-10-16T12:00:00Z', SEP_8)], at(SEP_8));
      expect(reconcileDeadline(repeated, at(SEP_8)).state).not.toBe('conflict');
      const moved = applyReadings(decided, [read('calendar', 'Due 2026-10-19T12:00:00Z', SEP_8)], at(SEP_8));
      expect(reconcileDeadline(moved, at(SEP_8)).state).toBe('conflict');
    });
  });

  it('leaves no date behind when the only one is withdrawn', () => {
    const undated = blank({ due: { iso: null, raw: 'Due in week 6', zoneEvidence: 'none', timeAssumed: false, confidence: 'low' } });
    const dated = correct(undated, '2026-10-16T21:00:00.000Z', SEP_5);
    expect(reminderTargets(dated, ZONE)).toHaveLength(1);
    // A rescan in between still finds no date, in new words.
    const reread = mergeDeadline(dated, { ...undated, due: { ...undated.due, raw: 'Due in week 7' }, updatedAt: SEP_8 }, at(SEP_8));
    for (const [task, raw] of [[dated, 'Due in week 6'], [reread, 'Due in week 7']] as const) {
      const undone = resolveDeadline(task, { kind: 'reopen' }, at(SEP_8))!;
      expect(undone.due).toMatchObject({ iso: null, raw });
      expect(reconcileDeadline(undone, at(SEP_8))).toMatchObject({ state: 'uncertain', decidedByStudent: false, due: { iso: null } });
      expect(reminderTargets(undone, ZONE)).toEqual([]);
      expect(courseTaskSchema.safeParse(undone).success).toBe(true);
    }
  });

  it('can be undone, and corrected again to the same date', () => {
    const corrected = correct(conflicted(), 'Oct 16, 2026 5:00 PM', SEP_5);
    const reopened = resolveDeadline(corrected, { kind: 'reopen' }, at(SEP_8))!;
    expect(reconcileDeadline(reopened, at(SEP_8)).state).toBe('conflict');
    expect(reconcileDeadline(correct(reopened, 'Oct 16, 2026 5:00 PM', SEP_8), at(SEP_8)).decidedByStudent).toBe(true);
  });

  it('refuses to act on a reading that has been replaced', () => {
    const task = conflicted();
    const id = task.deadlineReadings!.find((entry) => entry.source === 'assignment-page')!.id;
    const moved = applyReadings(task, [read('assignment-page', 'Due Oct 28, 2026 11:59 PM', SEP_5)], at(SEP_5));
    expect(resolveDeadline(moved, { kind: 'use-source', readingId: id, seen: [] }, at(SEP_5))).toBeNull();
    expect(resolveDeadline(moved, { kind: 'use-source', readingId: 'unknown', seen: [] }, at(SEP_5))).toBeNull();
  });
});

describe('an exact time that turns up after a bare date', () => {
  const NINE = '2026-10-14T13:00:00.000Z';
  const FIVE = '2026-10-14T21:00:00.000Z';
  const bare = read('assignment-page', 'Due Oct 14, 2026', SEP_1);
  const states = (task: CourseTask, now: string) => reconcileDeadline(task, at(now)).groups.map((group) => group.lead.due.iso);

  it.each([
    ['another LMS page', 'calendar' as const],
    ['the page that gave only the day', 'assignment-page' as const],
  ])('is not dismissed when %s gives it, though the student had set a later time that day', (_who, source) => {
    const decided = correct(visits(bare), '2026-10-14T17:00', SEP_5);
    expect(reconcileDeadline(decided, at(SEP_5))).toMatchObject({ state: 'agreed', due: { iso: FIVE } });
    const told = applyReadings(decided, [read(source, 'Due Oct 14, 2026 9:00 AM', SEP_8)], at(SEP_8));
    expect(reconcileDeadline(told, at(SEP_8))).toMatchObject({ state: 'conflict', due: { iso: NINE } });
    expect(states(told, SEP_8)).toEqual([NINE, FIVE]);
    expect(reminderTargets(told, ZONE)[0]?.task.due.iso).toBe(NINE);
    // Once weighed, it is settled like any other date.
    const settled = correct(told, '2026-10-14T17:00', SEP_8);
    expect(reconcileDeadline(settled, at(SEP_8))).toMatchObject({ state: 'agreed', due: { iso: FIVE } });
    const again = applyReadings(settled, [read(source, 'Due Oct 14, 2026 9:00 AM', '2026-09-09T12:00:00.000Z')], at('2026-09-09T12:00:00.000Z'));
    expect(states(again, '2026-09-09T12:00:00.000Z')).toEqual([FIVE]);
  });

  it('still counts a bare date as a repeat of the time already weighed', () => {
    const decided = correct(visits(read('assignment-page', 'Due Oct 14, 2026 9:00 AM', SEP_1)), '2026-10-21T17:00', SEP_5);
    const told = applyReadings(decided, [read('calendar', 'Due Oct 14, 2026', SEP_8)], at(SEP_8));
    expect(reconcileDeadline(told, at(SEP_8)).state).toBe('agreed');
  });

  it('is not a move, and does not hide the one before it', () => {
    const task = visits(read('assignment-page', 'Due Oct 7, 2026', SEP_1), read('assignment-page', 'Due Oct 14, 2026', SEP_5),
      read('assignment-page', 'Due Oct 14, 2026 9:00 AM', SEP_8));
    const { state, move, due } = reconcileDeadline(task, at(SEP_8));
    expect(due.iso).toBe(NINE);
    expect(state).toBe('moved');
    expect(move).toMatchObject({ gap: '7 days', noticedAt: SEP_5 });
    expect(task.dueHistory).toHaveLength(1);
    expect(task.dueChangedAt).toBe(SEP_5);

    const only = visits(bare, read('assignment-page', 'Due Oct 14, 2026 9:00 AM', SEP_8));
    expect(reconcileDeadline(only, at(SEP_8))).toMatchObject({ move: null, due: { iso: NINE } });
    expect(only).toMatchObject({ dueHistory: [] });
    expect(only.dueChangedAt).toBeUndefined();
  });

  it('does not make another source’s time that day look out of date', () => {
    const task = visits(bare, read('calendar', 'Due Oct 14, 2026 5:00 PM', SEP_5), read('assignment-page', 'Due Oct 14, 2026 9:00 AM', SEP_8));
    expect(reconcileDeadline(task, at(SEP_8))).toMatchObject({ state: 'conflict', due: { iso: NINE } });
  });

  it('is offered when it only may belong to the task', () => {
    const task = visits(bare, read('content', 'due October 14, 2026 at 9:00 AM', SEP_5, { standing: 'suggested' }));
    expect(reconcileDeadline(task, at(SEP_5)).suggestions.map((entry) => entry.due.iso)).toEqual([NINE]);
  });

  it('is mentioned when it was read less clearly', () => {
    const [stated, unsure] = [read('assignment-page', 'Due October 14, 2026', SEP_1), read('assignment-page', 'Due Oct 14 9:00 AM', SEP_5)];
    stated.due.confidence = 'high';
    unsure.due.confidence = 'low';
    const verdict = reconcileDeadline(visits(stated, unsure), at(SEP_5));
    expect(verdict.caveats).toContain('weaker-reading');
  });
});

describe('a stale panel', () => {
  it('does not settle a date that arrived after it was drawn', () => {
    const drawn = visits(
      read('assignment-page', 'Due Oct 21, 2026 11:59 PM', SEP_1),
      read('announcement', 'due October 14, 2026 at 11:59 PM', SEP_1),
    );
    const seen = openReadingIds(drawn.deadlineReadings!);
    const since = applyReadings(drawn, [read('calendar', 'Due Oct 9, 2026 11:59 PM', SEP_5)], at(SEP_5));
    const readingId = drawn.deadlineReadings!.find((entry) => entry.source === 'assignment-page')!.id;
    const decided = resolveDeadline(since, { kind: 'use-source', readingId, seen }, at(SEP_5))!;
    expect(reconcileDeadline(decided, at(SEP_5))).toMatchObject({ state: 'conflict', due: { iso: '2026-10-10T03:59:00.000Z' } });
  });
});

describe('a date the student types', () => {
  it('is taken in their own zone, without hedging', () => {
    expect(dueFromStudent('2026-10-16', '17:00', at(SEP_1))).toMatchObject({ iso: '2026-10-16T21:00:00.000Z', zoneEvidence: 'explicit', timeAssumed: false });
    expect(dueFromStudent('2026-10-16', null, at(SEP_1))).toMatchObject({ iso: '2026-10-16T04:00:00.000Z', timeAssumed: true });
  });
  it('is refused when it does not exist', () => {
    expect(dueFromStudent('2026-02-30', '17:00', at(SEP_1))).toBeNull();
    expect(dueFromStudent('2026-03-08', '02:30', at(SEP_1))).toBeNull();
  });
});

describe('reminders', () => {
  it('cover the later date only once the earlier has passed', () => {
    const targets = reminderTargets(visits(
      read('assignment-page', 'Due Oct 21, 2026 11:59 PM', SEP_1),
      read('announcement', 'due October 14, 2026 at 11:59 PM', SEP_1),
    ), ZONE);
    expect(targets.map((target) => [target.task.due.iso, target.notBefore, target.disputed])).toEqual([
      [OCT_14, 0, true], [OCT_21, Date.parse(OCT_14), true],
    ]);
  });
});

describe('suggestions', () => {
  const suggested = () => visits(
    read('assignment-page', 'Due Oct 21, 2026 11:59 PM', SEP_1),
    read('content', 'due October 14, 2026', SEP_1, { standing: 'suggested', match: 'Mentions "lab report"' }),
  );

  it('are offered and never applied', () => {
    const verdict = reconcileDeadline(suggested(), at(SEP_5));
    expect(verdict.state).not.toBe('conflict');
    expect(verdict.due.iso).toBe(OCT_21);
    expect(verdict.suggestions).toHaveLength(1);
  });

  it('count as evidence once accepted, and stay gone once dismissed', () => {
    const readingId = suggested().deadlineReadings!.find((entry) => entry.standing === 'suggested')!.id;
    const accepted = resolveDeadline(suggested(), { kind: 'accept-suggestion', readingId }, at(SEP_5))!;
    expect(reconcileDeadline(accepted, at(SEP_5)).state).toBe('conflict');

    const dismissed = resolveDeadline(suggested(), { kind: 'dismiss-suggestion', readingId }, at(SEP_5))!;
    const reread = applyReadings(dismissed, [read('content', 'due October 14, 2026', SEP_8, { standing: 'suggested' })], at(SEP_8));
    expect(reconcileDeadline(reread, at(SEP_8)).suggestions).toHaveLength(0);
  });
});

describe('the ledger', () => {
  it('closes a text date only when the page states another in its place', () => {
    const both = recordReadings([], [read('content', 'due Oct 14, 2026', SEP_1), read('content', 'due Oct 28, 2026', SEP_1)]);
    expect(both.every((entry) => entry.supersededAt === null)).toBe(true);
    const silent = recordReadings(both, [read('content', 'due Oct 14, 2026', SEP_5)]);
    expect(silent.every((entry) => entry.supersededAt === null)).toBe(true);
    const changed = recordReadings(both, [read('content', 'due Oct 14, 2026', SEP_5), read('content', 'due Oct 30, 2026', SEP_5)]);
    expect(changed.filter((entry) => entry.supersededAt !== null).map((entry) => entry.due.raw)).toEqual(['due Oct 28, 2026']);
  });

  it('stays bounded without dropping the date in force', () => {
    let task = blank();
    for (let day = 0; day < 90; day += 1) {
      const when = new Date(Date.parse(SEP_1) + day * 3_600_000).toISOString();
      const due = new Date(Date.UTC(2026, 9, 1 + day, 20)).toISOString();
      task = applyReadings(task, [read('assignment-page', `Due ${due}`, when)], at(when));
    }
    expect(task.deadlineReadings!.length).toBeLessThanOrEqual(MAX_DEADLINE_READINGS);
    expect(task.due.iso).toBe('2026-12-29T20:00:00.000Z');
    expect(courseTaskSchema.safeParse(task).success).toBe(true);
  });

  it('rebuilds a correction and a later change from a row that predates it', () => {
    const old = blank({
      deadlineReadings: undefined, studentEdited: true,
      due: { iso: '2026-10-16T21:00:00.000Z', raw: 'Due Oct 14', zoneEvidence: 'assumed-local', timeAssumed: false, confidence: 'confirmed' },
      corrections: [{ field: 'due.iso', originalValue: OCT_14, correctedValue: '2026-10-16T21:00:00.000Z', correctedAt: SEP_5 }],
      dueHistory: [{ iso: OCT_14, raw: 'Due Oct 14', observedAt: SEP_1, provenance: blank().provenance }],
      dueConflict: { observed: { iso: OCT_21, raw: 'Due Oct 21', observedAt: SEP_8, provenance: blank().provenance } },
    });
    const { readings, decision } = ledgerFromLegacy(old);
    expect(readings.map((entry) => [entry.source, entry.due.iso, entry.supersededAt !== null])).toEqual([
      ['assignment-page', OCT_14, true], ['assignment-page', OCT_21, false], ['student', '2026-10-16T21:00:00.000Z', false],
    ]);
    expect(decision?.kind).toBe('correction');
    expect(reconcileDeadline(old, at(SEP_8)).state).toBe('conflict');
  });

  it('never brings back a date the old row had already replaced', () => {
    const on = (pageType: string) => ({ ...blank().provenance, pageType });
    const moved = blank({
      deadlineReadings: undefined, dueChangedAt: SEP_5, updatedAt: SEP_8,
      due: { iso: OCT_21, raw: 'Due Oct 21', zoneEvidence: 'assumed-local', timeAssumed: false, confidence: 'high', lastObservedAt: SEP_8 },
      provenance: on('calendar'),
      dueHistory: [
        { iso: '2026-10-08T03:59:00.000Z', raw: 'Due Oct 7', observedAt: SEP_1, provenance: on('announcements') },
        { iso: OCT_14, raw: 'Due Oct 14', observedAt: SEP_1, provenance: on('assignment-list') },
      ],
    });
    const { readings } = ledgerFromLegacy(moved);
    expect(readings.map((entry) => entry.supersededAt === null)).toEqual([false, false, true]);
    expect(readings.map((entry) => entry.supersededBy)).toEqual([readings[1]!.id, readings[2]!.id, null]);
    expect(reconcileDeadline(moved, at(SEP_8))).toMatchObject({
      due: { iso: OCT_21 }, groups: { length: 1 }, move: { from: { due: { iso: OCT_14 } }, noticedAt: SEP_5 },
    });
    expect(reminderTargets(moved, ZONE)).toHaveLength(1);
  });

  it('nor when the student who corrected such a row undoes it', () => {
    const corrected = blank({
      deadlineReadings: undefined, studentEdited: true,
      due: { iso: '2026-10-16T21:00:00.000Z', raw: 'Due Oct 14', zoneEvidence: 'assumed-local', timeAssumed: false, confidence: 'confirmed' },
      corrections: [{ field: 'due.iso', originalValue: OCT_14, correctedValue: '2026-10-16T21:00:00.000Z', correctedAt: SEP_5 }],
      dueHistory: [{ iso: OCT_14, raw: 'Due Oct 14', observedAt: SEP_1, provenance: blank().provenance }],
      dueConflict: { observed: { iso: OCT_21, raw: 'Due Oct 21', observedAt: SEP_8, provenance: { ...blank().provenance, pageType: 'calendar' } } },
    });
    const undone = resolveDeadline(corrected, { kind: 'reopen' }, at(SEP_8))!;
    expect(reconcileDeadline(undone, at(SEP_8))).toMatchObject({ due: { iso: OCT_21 }, groups: { length: 1 } });
  });
});

describe('a time whose zone nobody stated', () => {
  const NINE_AM = 'Due October 14, 2026 at 9:00 AM';
  const ownDay = () => resolveDeadline(blank(), {
    kind: 'correct', due: dueFromStudent('2026-10-14', null, at(SEP_1))!, seen: [],
  }, at(SEP_1))!;

  it('is still in question beside a day the student set without a time', () => {
    const task = applyReadings(ownDay(), [read('assignment-page', NINE_AM, SEP_5)], at(SEP_5));
    const verdict = reconcileDeadline(task, at(SEP_5));
    expect(verdict.due).toMatchObject({ timeAssumed: false, zoneEvidence: 'assumed-local' });
    expect(verdict.caveats).toContain('no-zone');
    expect(verdict.doubts).toContain('no-zone');
    expect(taskNeedsReview(task, at(SEP_5))).toBe(true);
  });

  it('is still in question beside a page that names a zone for the day only', () => {
    const day = read('calendar', 'Due October 14, 2026', SEP_1);
    const task = visits({ ...day, due: { ...day.due, zoneEvidence: 'explicit', timeZone: ZONE } }, read('assignment-page', NINE_AM, SEP_5));
    expect(reconcileDeadline(task, at(SEP_5)).doubts).toContain('no-zone');
  });

  it('is settled by a source that gives the same time with its zone', () => {
    const task = visits(read('calendar', '2026-10-14T13:00:00Z', SEP_1), read('assignment-page', NINE_AM, SEP_5));
    expect(reconcileDeadline(task, at(SEP_5)).caveats).not.toContain('no-zone');
  });
});
