import type { Course, CourseTask, TaskKind } from '../domain';
import { deadlineInstant, isDated } from '../deadlines';
import { completionIsTrusted } from '../status';

/** A completion Motion cannot back up still counts as open work. */
export function isActiveTask(task: CourseTask): boolean {
  return !task.archived && !completionIsTrusted(task);
}

/** A lecture without date evidence is a resource, not a failed date parse. */
export function isUndatedMaterial(task: CourseTask): boolean {
  return (
    task.kind === 'content' && task.due.iso === null && !task.due.raw.trim() && !task.dueConflict
  );
}

/** Complete according to an older Motion, with nothing on record to show for it. */
export function needsCompletionCheck(task: CourseTask): boolean {
  return Boolean(task.statusReview) && isActiveTask(task);
}

/**
 * Whether a task belongs in the deadline lists. An unconfirmed completion that
 * is already past due is asked about once, in its own section, instead of
 * reappearing as overdue work the student probably handed in.
 */
export function belongsInDeadlines(task: CourseTask, now: Date, timeZone: string): boolean {
  if (!isActiveTask(task) || isUndatedMaterial(task)) return false;
  if (!task.statusReview) return true;
  return isDated(task.due) && deadlineInstant(task.due, timeZone) >= now.getTime();
}

export interface CourseworkFilters {
  query: string;
  courseId: string;
  kind: TaskKind | 'all';
  status: 'active' | 'completed' | 'all';
}

export function filterCoursework(
  tasks: CourseTask[],
  courses: Course[],
  filters: CourseworkFilters,
): CourseTask[] {
  const courseNames = new Map(
    courses.map((course) => [course.id, `${course.name} ${course.code ?? ''}`]),
  );
  const terms = filters.query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  return tasks
    .filter((task) => {
      if (task.archived || task.status === 'archived') return false;
      if (filters.courseId !== 'all' && task.courseId !== filters.courseId) return false;
      if (filters.kind !== 'all' && task.kind !== filters.kind) return false;
      if (filters.status === 'active' && !isActiveTask(task)) return false;
      if (filters.status === 'completed' && isActiveTask(task)) return false;
      const haystack = `${task.title} ${courseNames.get(task.courseId) ?? ''}`.toLocaleLowerCase();
      return terms.every((term) => haystack.includes(term));
    })
    .sort((a, b) => {
      if (a.due.iso && !b.due.iso) return -1;
      if (!a.due.iso && b.due.iso) return 1;
      return (
        (a.due.iso ?? '').localeCompare(b.due.iso ?? '') ||
        a.title.localeCompare(b.title) ||
        a.id.localeCompare(b.id)
      );
    });
}
