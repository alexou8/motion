import { describe, expect, it } from 'vitest';
import { courseTaskSchema, type CourseTask, type DateMention } from '../domain';
import { applyReadings } from './apply';
import { matchMentions, readMention, sentences } from './mentions';
import { reconcileDeadline } from './verdict';

/** Synthetic course text. No real course, person or date is described. */
const NOW = '2026-10-01T16:00:00.000Z';
const ZONE = 'America/Toronto';
const COURSE = 'd2l:363';
const OPTIONS = { now: new Date(NOW), timeZone: ZONE };

const provenance = (pageType: DateMention['provenance']['pageType']) => ({
  sourceUrl: `https://school.brightspace.com/d2l/${pageType}`, pageTitle: 'Synthetic', platformId: 'd2l', pageType, capturedAt: NOW, extractionVersion: 2,
});

const task = (id: string, title: string, overrides: Partial<CourseTask> = {}): CourseTask => courseTaskSchema.parse({
  id, courseId: COURSE, title, kind: 'assignment', dueConflict: null, status: 'todo', provenance: provenance('assignment-list'), createdAt: NOW, updatedAt: NOW,
  due: { iso: '2026-10-17T03:59:00.000Z', raw: 'Due Oct 16, 2026 11:59 PM', zoneEvidence: 'assumed-local', timeZone: ZONE, timeAssumed: false, confidence: 'high' },
  ...overrides,
});
const TASKS = [task('lab3', 'Lab 3 Circuits'), task('essay', 'Essay'), task('a2', 'Assignment 2: Joins'), task('other', 'Lab 3 Circuits', { courseId: 'd2l:999' })];

const say = (text: string, extra: Partial<DateMention> = {}): DateMention =>
  ({ text, courseId: COURSE, links: [], provenance: provenance('content-topic'), ...extra });
const read = (text: string, extra: Partial<DateMention> = {}, tasks = TASKS) => readMention(say(text, extra), tasks, ZONE);
const summary = (text: string, extra: Partial<DateMention> = {}) =>
  read(text, extra).map(({ taskId, reading }) => [taskId, reading.standing, reading.due.iso]);

const OCT_14_NIGHT = '2026-10-15T03:59:00.000Z';

describe('dates written in course text', () => {
  it.each([
    'Lab 3 Circuits is due October 14, 2026 at 11:59 PM.',
    'Reminder: please submit Lab 3 Circuits by Oct. 14, 2026 at 11:59 p.m.',
    'Lab 3 Circuits | Due: Oct 14, 2026 11:59 PM',
    'Lab 3 Circuits is now due Wednesday, October 14, 2026 at 11:59 PM',
  ])('is evidence when one item, one date and nothing else is stated: %s', (text) => {
    expect(summary(text)).toEqual([['lab3', 'observed', OCT_14_NIGHT]]);
  });

  it.each([
    ['a different part of the work', 'The outline for Lab 3 Circuits is due October 14, 2026.'],
    ['a condition', 'Lab 3 Circuits is due October 14, 2026 unless you have an extension.'],
    ['a date that no longer applies', 'Lab 3 Circuits was due October 14, 2026.'],
    ['a move that names both dates', 'Lab 3 Circuits: deadline moved from October 14, 2026 to October 21, 2026.'],
    ['a title of one ordinary word', 'The essay is due October 14, 2026.'],
    ['a short name for the item', 'A2 is due October 14, 2026.'],
    ['a day and month that could be swapped', 'Lab 3 Circuits is due 10/11/2026.'],
  ])('only suggests on %s', (_what, text) => {
    const found = read(text);
    expect(found).toHaveLength(1);
    expect(found[0]!.reading.standing).toBe('suggested');
    expect(found[0]!.reading.match).toBeTruthy();
  });

  it.each([
    ['no word says it is a deadline', 'Lab 3 Circuits will be discussed on October 14, 2026.'],
    ['no item is named', 'Everything is due October 14, 2026.'],
    ['another numbered item is named', 'Lab 4 is due October 14, 2026.'],
    ['two items are named', 'Lab 3 Circuits and Assignment 2: Joins are due October 14, 2026.'],
    ['several dates are listed', 'Lab 3 Circuits is due October 14, October 21 or October 28, 2026.'],
  ])('says nothing when %s', (_what, text) => {
    expect(read(text)).toEqual([]);
  });

  it('never matches an item in another course', () => {
    expect(read('Lab 3 Circuits is due October 14, 2026.', { courseId: 'd2l:999' }).map((entry) => entry.taskId)).toEqual(['other']);
  });

  it('keeps the date after the move, not the one before it', () => {
    expect(read('Lab 3 Circuits: deadline moved from October 14, 2026 to October 21, 2026 at 11:59 PM.')[0]!.reading.due.iso)
      .toBe('2026-10-22T03:59:00.000Z');
  });

  it('uses a link only in the sentence that contains it', () => {
    const links = [{ taskId: 'lab3', label: 'the circuits lab' }];
    expect(summary('Submit the circuits lab by October 14, 2026 at 11:59 PM.', { links })).toEqual([['lab3', 'observed', OCT_14_NIGHT]]);
    expect(summary('Read the circuits lab first. The midterm report is due October 14, 2026.', { links })).toEqual([]);
  });

  it('reads an item\u2019s own page, but not as a date for its parts', () => {
    expect(summary('Due October 14, 2026 at 11:59 PM.', { ownTaskId: 'lab3' })).toEqual([['lab3', 'observed', OCT_14_NIGHT]]);
    expect(summary('Peer comments are due October 14, 2026 at 11:59 PM.', { ownTaskId: 'lab3' })).toEqual([['lab3', 'suggested', OCT_14_NIGHT]]);
  });

  it('only suggests what a heading implies', () => {
    expect(summary('It is now due October 14, 2026 at 11:59 PM.', { heading: 'Lab 3 Circuits extended' })).toEqual([['lab3', 'suggested', OCT_14_NIGHT]]);
  });

  it('keeps the exact wording and where it was', () => {
    const [found] = read('Hello. Lab 3 Circuits is due October 14, 2026.', { provenance: provenance('announcements') });
    expect(found!.reading).toMatchObject({ source: 'announcement', due: { raw: 'Lab 3 Circuits is due October 14, 2026.', timeAssumed: true } });
  });

  it('splits sentences without breaking dates and times', () => {
    expect(sentences('Lab 3 is due Oct. 14 at 11:59 p.m. Bring a printout. Late work loses marks.')).toEqual([
      'Lab 3 is due Oct. 14 at 11:59 p.m. Bring a printout.', 'Late work loses marks.',
    ]);
  });
});

describe('text beside the date Brightspace shows', () => {
  const after = (...texts: string[]) => {
    const readings = matchMentions(texts.map((text) => say(text)), TASKS, ZONE).get('lab3') ?? [];
    return reconcileDeadline(applyReadings(TASKS[0]!, readings, OPTIONS), OPTIONS);
  };

  it('is a conflict when they differ, and the earlier date drives reminders', () => {
    const verdict = after('Lab 3 Circuits is due October 14, 2026 at 11:59 PM.');
    expect(verdict.state).toBe('conflict');
    expect(verdict.gap).toBe('2 days');
    expect(verdict.due.iso).toBe(OCT_14_NIGHT);
  });

  it('is agreement when they give the same time', () => {
    expect(after('Lab 3 Circuits is due October 16, 2026 at 11:59 PM.')).toMatchObject({ state: 'agreed', due: { iso: '2026-10-17T03:59:00.000Z' } });
  });

  it('is no conflict when it gives only the day, but leaves the missing zone in question', () => {
    const verdict = after('Lab 3 Circuits is due October 16, 2026.');
    expect(verdict.groups).toHaveLength(1);
    expect(verdict).toMatchObject({ state: 'uncertain', caveats: ['no-zone'], due: { iso: '2026-10-17T03:59:00.000Z' } });
  });

  it('never applies a weak match, and offers it only when it says something new', () => {
    const verdict = after('The outline for Lab 3 Circuits is due October 14, 2026 at 11:59 PM.');
    expect(verdict.state).not.toBe('conflict');
    expect(verdict.due.iso).toBe('2026-10-17T03:59:00.000Z');
    expect(verdict.suggestions).toHaveLength(1);
    expect(after('The report for Lab 3 Circuits is due October 16, 2026.').suggestions).toEqual([]);
    expect(after('The outline for Lab 3 Circuits was due September 14, 2026.').suggestions).toEqual([]);
  });
});

describe('a time stated for part of an item', () => {
  const WHOLE = 'Lab 3 Circuits is due October 14, 2026.';
  const PART = 'The outline for Lab 3 Circuits is due October 14, 2026 at 9 AM.';
  const NINE = '2026-10-14T13:00:00.000Z';
  const undated = task('lab3', 'Lab 3 Circuits', { deadlineReadings: [], due: { iso: null, raw: '', zoneEvidence: 'none', timeAssumed: false, confidence: 'low' } });
  const readings = (...texts: string[]) => matchMentions(texts.map((text) => say(text)), [undated], ZONE).get('lab3')!;
  const visit = (item: CourseTask, ...texts: string[]) => applyReadings(item, readings(...texts), OPTIONS);

  it.each<[string, string[][]]>([
    ['after the whole', [[WHOLE, PART]]],
    ['before the whole', [[PART, WHOLE]]],
    ['on a later visit', [[WHOLE], [WHOLE, PART]]],
    ['on an earlier visit', [[PART], [PART, WHOLE]]],
    ['twice, in either order', [[WHOLE, PART], [PART, WHOLE]]],
  ])('never becomes the deadline of the whole when read %s', (_when, visits) => {
    const item = visits.reduce((current, texts) => visit(current, ...texts), undated);
    expect(item.deadlineReadings!.filter((entry) => entry.supersededAt === null)
      .map((entry) => [entry.standing, entry.due.timeAssumed]).sort()).toEqual([['observed', true], ['suggested', false]]);
    expect(item.due).toMatchObject({ timeAssumed: true, raw: WHOLE });
    const verdict = reconcileDeadline(item, OPTIONS);
    expect(verdict.driver).toMatchObject({ standing: 'observed', due: { timeAssumed: true } });
    // It is still offered, for the student to accept or not.
    expect(verdict.suggestions.map((entry) => entry.due.iso)).toEqual([NINE]);
  });

  it('still counts once the page states it for the whole', () => {
    const item = visit(visit(undated, WHOLE, PART), 'Lab 3 Circuits is due October 14, 2026 at 9 AM.');
    expect(reconcileDeadline(item, OPTIONS).due.iso).toBe(NINE);
  });
});
