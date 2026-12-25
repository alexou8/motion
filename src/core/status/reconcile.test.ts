import { describe, expect, it } from 'vitest';
import { courseTaskSchema, type CourseTask, type StatusClaim } from '../domain';
import { completionIsTrusted, reconcileStatus, studentStatus } from './reconcile';

const T = (day: number) => `2026-09-${String(day).padStart(2, '0')}T12:00:00.000Z`;

/** Synthetic rows. `claim` is what the row said; omit it for unreadable wording. */
function task(at: string, claim?: StatusClaim, pageType = 'assignment-list', extra: Partial<CourseTask> = {}): CourseTask {
  const provenance = {
    sourceUrl: 'https://lms.example.test/task', pageTitle: 'Synthetic', platformId: 'd2l', pageType, capturedAt: at, extractionVersion: 2,
  };
  const status = claim === 'submitted' || claim === 'graded' || claim === 'in-progress' ? claim : 'todo';
  return courseTaskSchema.parse({
    id: 't', courseId: 'c', title: 'Synthetic', kind: 'assignment', status, weight: null, provenance,
    due: { iso: T(20), raw: 'Due', zoneEvidence: 'explicit', confidence: 'high' },
    ...(claim ? { statusEvidence: [{ claim, raw: claim, source: 'lms-page', provenance, observedAt: at }] } : {}),
    createdAt: at, updatedAt: at, ...extra,
  });
}
const merge = (existing: CourseTask, incoming: CourseTask): CourseTask => ({ ...existing, ...reconcileStatus(existing, incoming) });

describe('reconcileStatus', () => {
  it('lets unknown wording change nothing, in either direction', () => {
    expect(merge(task(T(1), 'submitted'), task(T(2))).status).toBe('submitted');
    expect(merge(task(T(1)), task(T(2))).status).toBe('todo');
    expect(merge(task(T(1), 'in-progress'), task(T(2))).status).toBe('in-progress');
  });

  it('a stale list row cannot undo a submission the assignment page confirmed', () => {
    const confirmed = task(T(1), 'submitted', 'assignment');
    const merged = merge(confirmed, task(T(2), 'not-submitted', 'assignment-list'));
    expect(merged.status).toBe('submitted');
    expect(merged.statusEvidence?.map((entry) => entry.claim)).toEqual(['submitted', 'not-submitted']);
  });

  it('a newer explicit negative of equal standing does undo it', () => {
    expect(merge(task(T(1), 'submitted'), task(T(2), 'not-submitted')).status).toBe('todo');
    expect(merge(task(T(1), 'submitted', 'assignment'), task(T(2), 'not-submitted', 'assignment')).status).toBe('todo');
  });

  it('an older negative never undoes a newer submission', () => {
    expect(merge(task(T(5), 'submitted'), task(T(2), 'not-submitted')).status).toBe('submitted');
  });

  it('an explicit reopening restores the task whichever page said it', () => {
    const merged = merge(task(T(1), 'graded', 'assignment'), task(T(2), 'reopened', 'assignment-list'));
    expect(merged.status).toBe('todo');
    // ...and the submission that follows it completes the task again.
    expect(merge(merged, task(T(3), 'submitted')).status).toBe('submitted');
    // ...but a re-read of the submission that preceded it does not.
    expect(merge(merged, task(T(1), 'submitted')).status).toBe('todo');
  });

  it('keeps the student’s answer until the LMS says something newer', () => {
    const existing = task(T(1), 'submitted');
    const corrected = {
      ...existing,
      ...studentStatus(existing, 'todo', T(3)),
      corrections: [{ field: 'status', originalValue: 'submitted', correctedValue: 'todo', correctedAt: T(3) }],
    };
    expect(merge(corrected, task(T(2), 'submitted')).status).toBe('todo');
    expect(merge(corrected, task(T(4), 'submitted')).status).toBe('submitted');
  });

  it('does not trust a completion that is waiting for review, and settles it on real evidence', () => {
    const flagged = task(T(1), undefined, 'assignment-list', {
      status: 'submitted', statusReview: { reason: 'unverified-completion', flaggedAt: T(1) },
    });
    expect(completionIsTrusted(flagged)).toBe(false);
    expect(merge(flagged, task(T(2))).statusReview).toBeTruthy();
    expect(merge(flagged, task(T(2), 'not-submitted'))).toMatchObject({ status: 'todo', statusReview: null });
    expect(merge(flagged, task(T(2), 'submitted'))).toMatchObject({ status: 'submitted', statusReview: null });
  });
});
