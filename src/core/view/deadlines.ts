import type { CourseTask } from '../domain';
import { reconcileDeadline, type VerdictOptions } from '../deadlines';
import { belongsInDeadlines, isUndatedMaterial } from './coursework';
import { deadlineNeedsAnswer } from './explainDeadline';

export interface DeadlineBuckets {
  today: CourseTask[];
  upcoming: CourseTask[];
  overdue: CourseTask[];
  needsReview: CourseTask[];
}

function calendarDay(date: Date, formatter: Intl.DateTimeFormat): number {
  const parts = formatter.formatToParts(date);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
  return Math.floor(Date.UTC(get('year'), get('month') - 1, get('day')) / DAY_MS);
}

const DAY_MS = 24 * 60 * 60 * 1000;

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

  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  const today = calendarDay(now, formatter);

  for (const task of tasks) {
    if (!belongsInDeadlines(task, now, timeZone)) continue;

    if (taskNeedsReview(task, { now, timeZone })) {
      buckets.needsReview.push(task);
      continue;
    }

    const due = new Date(task.due.iso as string);
    const dueMs = due.getTime();

    const dueDay = calendarDay(due, formatter);
    if (dueMs < now.getTime()) {
      buckets.overdue.push(task);
    } else if (dueDay === today) {
      buckets.today.push(task);
    } else if (dueDay <= today + 7) {
      buckets.upcoming.push(task);
    }
  }

  return buckets;
}
