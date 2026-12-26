import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { applyReadings, ledgerOf, resolveDeadline, type NewReading } from '../../core/deadlines';
import { courseTaskSchema, type CourseTask, type DueDate, type Provenance } from '../../core/domain';
import { statusRevision } from '../../core/status';
import type { MotionCommand } from '../bridge';
import { DeadlineEvidence, DeadlineReview } from './DeadlineReview';

/** Synthetic coursework. */
const NOW = new Date('2026-10-01T16:00:00.000Z');
const ZONE = 'America/Toronto';
const OPTIONS = { now: NOW, timeZone: ZONE };

const from = (pageType: Provenance['pageType'], pageTitle: string): Provenance => ({
  sourceUrl: `https://school.brightspace.com/d2l/${pageType}`, pageTitle, platformId: 'd2l', pageType, capturedAt: NOW.toISOString(), extractionVersion: 2,
});
const due = (iso: string, raw: string): DueDate =>
  ({ iso, raw, zoneEvidence: 'assumed-local', timeZone: ZONE, timeAssumed: false, confidence: 'high', lastObservedAt: NOW.toISOString() });
const calendar = (iso: string, raw: string, at = NOW.toISOString()): NewReading =>
  ({ source: 'calendar', channel: 'calendar', role: 'due', standing: 'observed', due: { ...due(iso, raw), lastObservedAt: at }, provenance: from('calendar', 'Calendar') });
const syllabus = (iso: string, raw: string, standing: NewReading['standing'] = 'observed'): NewReading =>
  ({ source: 'content', channel: 'content:syllabus', role: 'due', standing, match: 'Matched by its full title.', due: due(iso, raw), provenance: from('content-topic', 'Course syllabus') });

const lab = (...readings: NewReading[]): CourseTask => applyReadings(courseTaskSchema.parse({
  id: 'lab', courseId: 'c', title: 'Lab 3', kind: 'assignment', dueConflict: null, status: 'todo', provenance: from('assignment-list', 'Assignments'),
  due: { iso: null, raw: '', zoneEvidence: 'none', confidence: 'low' }, createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), deadlineReadings: [],
}), readings, OPTIONS);

const OCT_14 = '2026-10-15T03:59:00.000Z';
const OCT_16 = '2026-10-17T03:59:00.000Z';
const conflicted = () => lab(syllabus(OCT_14, 'Lab 3 | Due: Oct 14'), calendar(OCT_16, 'Due Oct 16'));

function show(tasks: CourseTask[], answer = true) {
  const send = vi.fn(async (_command: MotionCommand) => answer);
  const focusAfter = createRef<HTMLHeadingElement>();
  render(<><h2 ref={focusAfter} tabIndex={-1}>Deadlines</h2><DeadlineReview tasks={tasks} courseNames={new Map([['c', 'TEST 101']])} now={NOW} timeZone={ZONE} send={send} focusAfter={focusAfter} /></>);
  return { send, focusAfter, user: userEvent.setup() };
}

describe('dates that disagree', () => {
  it('says who disagrees, by how much, and what is used meanwhile', () => {
    show([conflicted()]);
    expect(screen.getByText('The syllabus and the course calendar disagree by 2 days.')).toBeVisible();
    expect(screen.getByText(/reminders use the earliest date that has not passed: Wed, Oct 14/)).toBeVisible();
    const sources = within(screen.getByRole('list', { name: 'What each source says' }));
    expect(sources.getByText('\u201cLab 3 | Due: Oct 14\u201d')).toBeVisible();
    expect(sources.getByText('\u201cDue Oct 16\u201d')).toBeVisible();
    expect(sources.getAllByRole('link')).toHaveLength(2);
  });

  it('sends the chosen date with what was on screen, then moves focus to the heading', async () => {
    const task = conflicted();
    const { send, user, focusAfter } = show([task]);
    await user.click(screen.getByRole('button', { name: /Use this date\s+Fri, Oct 16.*course calendar/ }));
    const ids = ledgerOf(task).readings;
    expect(send).toHaveBeenCalledWith({
      type: 'resolve-deadline', taskId: 'lab',
      resolution: { kind: 'use-source', readingId: ids.find((entry) => entry.source === 'calendar')!.id, seen: ids.map((entry) => entry.id) },
    });
    expect(focusAfter.current).toHaveFocus();
    expect(screen.getByRole('status')).toHaveTextContent('Saved for Lab 3.');
  });

  it('claims nothing was saved when the worker refuses', async () => {
    const { user, focusAfter } = show([conflicted()], false);
    await user.click(screen.getByRole('button', { name: /Use this date\s+Fri/ }));
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
    expect(focusAfter.current).not.toHaveFocus();
  });

  it('lets the student set a date of their own', async () => {
    const { send, user } = show([conflicted()]);
    await user.click(screen.getByRole('button', { name: 'Set the date myself' }));
    expect(screen.getByLabelText('Date')).toHaveValue('2026-10-14');
    expect(screen.getByLabelText('Time (optional)')).toHaveValue('23:59');
    await user.clear(screen.getByLabelText('Date'));
    await user.type(screen.getByLabelText('Date'), '2026-10-15');
    await user.click(screen.getByRole('button', { name: 'Save date' }));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ resolution: expect.objectContaining({ kind: 'correct', date: '2026-10-15', time: '23:59' }) }));
  });

  it('does not count a date read while the student was typing as one they weighed', async () => {
    const task = conflicted();
    const send = vi.fn(async (_command: MotionCommand) => true);
    const view = (shown: CourseTask) => (
      <DeadlineReview tasks={[shown]} courseNames={new Map()} now={NOW} timeZone={ZONE} send={send} focusAfter={createRef<HTMLElement>()} />
    );
    const { rerender } = render(view(task));
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Set the date myself' }));
    const earlier: NewReading = { ...calendar('2026-10-09T03:59:00.000Z', 'Due Oct 8'), source: 'announcement', channel: 'announcement:x', provenance: from('announcements', 'News') };
    const since = applyReadings(task, [earlier], OPTIONS);
    rerender(view(since));
    await user.click(screen.getByRole('button', { name: 'Save date' }));

    const { resolution } = send.mock.calls[0]![0] as Extract<MotionCommand, { type: 'resolve-deadline' }>;
    expect(resolution).toMatchObject({ kind: 'correct', seen: ledgerOf(task).readings.map((entry) => entry.id) });
    expect(ledgerOf(since).readings).toHaveLength(3);
  });

  it('says a settled question is open again when a new date is read', () => {
    const first = conflicted();
    const readings = ledgerOf(first).readings;
    const settled = resolveDeadline(first, {
      kind: 'use-source', readingId: readings.find((entry) => entry.source === 'calendar')!.id, seen: readings.map((entry) => entry.id),
    }, OPTIONS)!;
    show([applyReadings(settled, [syllabus('2026-10-13T03:59:00.000Z', 'Lab 3 | Due: Oct 12')], OPTIONS)]);
    expect(screen.getByText(/You settled on Fri, Oct 16.*asking again.*reminders use the earlier date/)).toBeVisible();
  });

  it('explains 12:00 AM against 11:59 PM on the same day', () => {
    show([lab(syllabus('2026-10-14T04:00:00.000Z', 'Due Oct 14 12:00 AM'), calendar(OCT_14, 'Due Oct 14 11:59 PM'))]);
    expect(screen.getByText(/often a typing slip/)).toBeInTheDocument();
  });

  it('shows nothing for sources that agree, or a disagreement long past', () => {
    show([
      lab(syllabus(OCT_14, 'a'), calendar(OCT_14, 'b')),
      lab(syllabus('2026-08-02T03:59:00.000Z', 'a'), calendar('2026-08-05T03:59:00.000Z', 'b')),
    ]);
    expect(screen.queryByText(/Check these dates/)).not.toBeInTheDocument();
  });
});

describe('dates that moved', () => {
  it('shows the old date, the new one and when it was noticed', async () => {
    const task = lab(calendar(OCT_16, 'Due Oct 16', '2026-09-28T16:00:00.000Z'));
    const moved = applyReadings(task, [calendar(OCT_14, 'Due Oct 14', '2026-10-01T14:00:00.000Z')], OPTIONS);
    const { send, user } = show([moved]);
    expect(screen.getByText('The course calendar moved this date 2 days earlier.')).toBeVisible();
    expect(screen.getByText(/Motion now uses Wed, Oct 14.*Noticed 2h ago/)).toBeVisible();
    expect(within(screen.getByRole('list', { name: 'Before and after' })).getByText(/Fri, Oct 16/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: /Got it/ }));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ resolution: expect.objectContaining({ kind: 'acknowledge-move' }) }));
  });
});

describe('uncertain matches and old completions', () => {
  it('offers a weak match without using it', async () => {
    const { send, user } = show([lab(calendar(OCT_16, 'Due Oct 16'), syllabus(OCT_14, 'Outline for Lab 3 due Oct 14', 'suggested'))]);
    expect(screen.queryByText(/Check these dates/)).not.toBeInTheDocument();
    await user.click(screen.getByText(/Dates that may belong to your work/));
    await user.click(screen.getByRole('button', { name: /Dismiss\s+the date for Lab 3/ }));
    expect(send).toHaveBeenCalledWith(expect.objectContaining({ resolution: expect.objectContaining({ kind: 'dismiss-suggestion' }) }));
  });

  it('asks about a completion that has no evidence', async () => {
    const task = { ...lab(calendar(OCT_16, 'Due Oct 16')), status: 'submitted' as const, statusReview: { reason: 'unverified-completion' as const, flaggedAt: NOW.toISOString() } };
    const { send, user } = show([task]);
    await user.click(screen.getByRole('button', { name: /Not yet\s+for Lab 3/ }));
    expect(send).toHaveBeenCalledWith({ type: 'confirm-completion', taskId: 'lab', handedIn: false, seen: statusRevision(task) });
  });
});

describe('evidence behind one date', () => {
  it('shows a date that was set aside, with the reason', () => {
    render(<DeadlineEvidence task={lab(calendar(OCT_16, 'Due Oct 16'), syllabus('2025-10-15T03:59:00.000Z', 'Lab 3 due Oct 14, 2025'))} now={NOW} timeZone={ZONE} send={vi.fn()} />);
    expect(screen.getByText(/probably another term/)).toBeVisible();
  });
});
