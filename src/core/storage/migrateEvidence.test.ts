import { beforeEach, describe, expect, it } from 'vitest';
import { courseTaskSchema, type CourseTask } from '../domain';
import { deleteDatabase, openDatabase, putRecord } from './db';
import { Repository } from './repository';
import { DB_VERSION, STORE } from './schema';
import { upsertExtractedTask } from './repositories';
import { resolveDeadline } from '../deadlines';
import { planReminders } from '../reminders/planner';
import { DEFAULT_REMINDER_PREFERENCES } from '../reminders/preferences';

const NAME = 'motion-test-v5';
const AT = '2026-09-01T12:00:00.000Z';
const LATER = '2026-09-02T12:00:00.000Z';
const DUE = '2026-10-15T03:59:00.000Z';
const provenance = {
  sourceUrl: 'https://learn.example.edu/d2l/lms/dropbox', pageTitle: 'Synthetic assignments', platformId: 'd2l',
  pageType: 'assignment-list', capturedAt: AT, extractionVersion: 1, strategy: 'row',
};

/** A row exactly as schema v4 wrote it: none of the evidence fields exist. */
function v4Row(id: string, overrides: Record<string, unknown> = {}) {
  return {
    id, courseId: 'd2l:1', title: `Synthetic ${id}`, kind: 'assignment',
    due: { iso: DUE, raw: 'Due Oct 14, 2026 11:59 PM', zoneEvidence: 'assumed-local', timeZone: 'America/Toronto', timeAssumed: false, confidence: 'high', lastObservedAt: AT },
    dueHistory: [], dueConflict: null, status: 'todo', weight: null, provenance, corrections: [],
    studentEdited: false, manual: false, archived: false, createdAt: AT, updatedAt: LATER, ...overrides,
  };
}

async function upgrade(rows: unknown[]) {
  const old = await openDatabase(NAME, 4);
  expect(old.version).toBe(4);
  for (const row of rows) await putRecord(old, STORE.tasks, row);
  old.close();
  const db = await openDatabase(NAME);
  expect(db.version).toBe(DB_VERSION);
  const result = await new Repository(db, STORE.tasks, courseTaskSchema).all();
  return { db, corrupted: result.corrupted, tasks: new Map(result.records.map((task) => [task.id, task])) };
}

const reminders = (task: CourseTask) =>
  planReminders([task], { ...DEFAULT_REMINDER_PREFERENCES, enabled: true }, new Date(LATER), 'America/Toronto');

describe('schema v5 migration from v4 records', () => {
  beforeEach(() => deleteDatabase(NAME));

  it('asks about a completion with nothing behind it, and keeps reminding', async () => {
    const { db, tasks } = await upgrade([v4Row('a', { status: 'submitted' }), v4Row('b', { status: 'graded' }), v4Row('c')]);
    for (const id of ['a', 'b']) {
      expect(tasks.get(id)?.statusReview).toMatchObject({ reason: 'unverified-completion' });
      expect(reminders(tasks.get(id)!)).not.toHaveLength(0);
    }
    // The status itself is not rewritten: that would be a guess the other way.
    expect(tasks.get('a')?.status).toBe('submitted');
    expect(tasks.get('c')?.statusReview ?? null).toBeNull();
    db.close();
  });

  it('keeps completions whose origin is still on the row', async () => {
    const { db, tasks } = await upgrade([
      v4Row('told', { status: 'submitted', studentEdited: true, corrections: [{ field: 'status', originalValue: 'todo', correctedValue: 'submitted', correctedAt: LATER }] }),
      v4Row('scan', { status: 'submitted', updatedAt: AT, provenance: { ...provenance, pageType: 'calendar', strategy: 'lms-api' } }),
      v4Row('scan-then-page', { status: 'submitted', provenance: { ...provenance, strategy: 'lms-api' } }),
      v4Row('overridden', { status: 'submitted', studentEdited: true, corrections: [{ field: 'status', originalValue: 'submitted', correctedValue: 'todo', correctedAt: AT }] }),
    ]);
    expect(tasks.get('told')).toMatchObject({ statusReview: null, statusEvidence: [{ source: 'student', claim: 'submitted' }] });
    expect(tasks.get('scan')).toMatchObject({ statusReview: null, statusEvidence: [{ source: 'lms-api' }] });
    expect(tasks.get('scan-then-page')?.statusReview).not.toBeNull();
    expect(tasks.get('overridden')?.statusReview).not.toBeNull();
    db.close();
  });

  it('lets the next visit settle a flagged row either way', async () => {
    const { db } = await upgrade([v4Row('a', { status: 'submitted' }), v4Row('b', { status: 'submitted' })]);
    const seen = '2026-09-03T12:00:00.000Z';
    const visit = (id: string, claim: 'submitted' | 'not-submitted') => upsertExtractedTask(db, courseTaskSchema.parse({
      ...v4Row(id), updatedAt: seen, status: claim === 'submitted' ? 'submitted' : 'todo',
      statusEvidence: [{ claim, raw: claim, source: 'lms-page', provenance, observedAt: seen }],
    }), () => false);
    expect((await visit('a', 'not-submitted')).task).toMatchObject({ status: 'todo', statusReview: null });
    expect((await visit('b', 'submitted')).task).toMatchObject({ status: 'submitted', statusReview: null });
    db.close();
  });

  it('carries dates, moves and corrections into the ledger unchanged', async () => {
    const { db, tasks } = await upgrade([
      v4Row('moved', { dueHistory: [{ iso: '2026-10-08T03:59:00.000Z', raw: 'Due Oct 7', observedAt: AT, provenance }] }),
      v4Row('undated', { due: { iso: null, raw: '', zoneEvidence: 'none', timeAssumed: false, confidence: 'low' } }),
    ]);
    expect(tasks.get('moved')?.due.iso).toBe(DUE);
    expect(tasks.get('moved')?.deadlineReadings?.map((entry) => entry.due.iso)).toEqual(['2026-10-08T03:59:00.000Z', DUE]);
    expect(tasks.get('undated')?.deadlineReadings).toEqual([]);
    db.close();
  });

  it('imports a replaced date as history, and what an undated row said before it was corrected', async () => {
    const { db, tasks } = await upgrade([
      v4Row('elsewhere', {
        dueHistory: [{ iso: '2026-10-08T03:59:00.000Z', raw: 'Due Oct 7', observedAt: AT, provenance }],
        provenance: { ...provenance, pageType: 'calendar' },
      }),
      v4Row('filled-in', {
        due: { iso: DUE, raw: 'Due in week 6', zoneEvidence: 'none', timeAssumed: false, confidence: 'confirmed' }, studentEdited: true,
        corrections: [{ field: 'due.iso', originalValue: null, correctedValue: DUE, correctedAt: LATER }],
      }),
    ]);
    expect(tasks.get('elsewhere')?.deadlineReadings?.map((entry) => entry.supersededAt === null)).toEqual([false, true]);
    const undone = resolveDeadline(tasks.get('filled-in')!, { kind: 'reopen' }, { now: new Date(LATER), timeZone: 'America/Toronto' });
    expect(undone?.due).toMatchObject({ iso: null, raw: 'Due in week 6' });
    db.close();
  });

  it('leaves an unreadable row in place and still upgrades the rest', async () => {
    const { db, tasks, corrupted } = await upgrade([{ id: 'broken', courseId: 'd2l:1', due: 'nonsense' }, v4Row('fine')]);
    expect(corrupted).toHaveLength(1);
    expect(tasks.get('fine')?.deadlineReadings).toHaveLength(1);
    db.close();
  });
});
