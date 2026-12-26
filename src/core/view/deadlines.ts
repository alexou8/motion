import type { CourseTask } from '../domain';
import { civilTime, dayZone, deadlineInstant, isDated, reconcileDeadline, type VerdictOptions } from '../deadlines';
import { belongsInDeadlines, isUndatedMaterial } from './coursework';
import { deadlineNeedsAnswer } from './explainDeadline';

export interface DeadlineBuckets {
  today: CourseTask[];
  upcoming: CourseTask[];
  overdue: CourseTask[];
  needsReview: CourseTask[];
}

/**
 * Whether a date is in question, by everything on record about it. The lists,
 * counts and badges all ask here, so none can call a date uncertain that the
 * sources agree on, or certain when they do not.
 */
export function taskNeedsReview(task: CourseTask, options: VerdictOptions): boolean {
  if (isUndatedMaterial(task)) return false;
  // Rows from before readings were kept hold a disagreement only in this field.
  if (!task.deadlineReadings && task.dueConflict) return true;
  const verdict = reconcileDeadline(task, options);
  if (verdict.state === 'conflict' && deadlineNeedsAnswer(verdict, options.now, options.timeZone)) return true;
  return verdict.due.iso === null || verdict.doubts.length > 0;
}

/**
 * Buckets tasks into Today / Upcoming (next 7 days, excl. today) / Overdue /
 * Needs review (VISION §25), using each task's current `due` value (already
 * the effective value after any student correction was applied upstream).
 * `now` and `timeZone` are injectable so bucketing is deterministic in tests.
 */
export function deadlineBuckets(tasks: CourseTask[], now: Date, timeZone: string): DeadlineBuckets {
  const buckets: DeadlineBuckets = { today: [], upcoming: [], overdue: [], needsReview: [] };

  const today = civilTime(now.toISOString(), timeZone).day;

  for (const task of tasks) {
    if (!belongsInDeadlines(task, now, timeZone)) continue;

    if (!isDated(task.due) || taskNeedsReview(task, { now, timeZone })) {
      buckets.needsReview.push(task);
      continue;
    }

    // The same end and the same day as the Week view and reminders use.
    const dueDay = civilTime(task.due.iso, dayZone(task.due, timeZone)).day;
    if (deadlineInstant(task.due, timeZone) < now.getTime()) {
      buckets.overdue.push(task);
    } else if (dueDay <= today) {
      buckets.today.push(task);
    } else if (dueDay <= today + 7) {
      buckets.upcoming.push(task);
    }
  }

  return buckets;
}
