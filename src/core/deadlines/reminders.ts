import type { CourseTask } from '../domain';
import { isDated } from './compare';
import { deadlineInstant, reconcileDeadline } from './verdict';

/** One date worth reminding about, for a task that may have several. */
export interface ReminderTarget {
  /** The task as if this date were the only one. */
  task: CourseTask;
  /** The last moment this date can still be met. */
  deadline: number;
  /** Reminders for this date stay silent until this moment. */
  notBefore: number;
  /** True when the course states more than one date. */
  disputed: boolean;
}

/**
 * The earliest date drives reminders. A later one takes over only when the
 * earlier has passed, so a disputed deadline neither doubles the noise nor
 * goes quiet after its first date.
 */
export function reminderTargets(task: CourseTask, timeZone: string): ReminderTarget[] {
  // Which dates exist does not depend on the clock, only which one leads.
  const { groups, due } = reconcileDeadline(task, { now: new Date(0), timeZone });
  if (groups.length === 0) {
    if (!isDated(due)) return [];
    return [{ task, deadline: deadlineInstant(due, timeZone), notBefore: 0, disputed: false }];
  }
  let notBefore = 0;
  return groups.flatMap(({ lead }) => {
    if (!isDated(lead.due)) return [];
    const deadline = deadlineInstant(lead.due, timeZone);
    const target = { task: { ...task, due: lead.due }, deadline, notBefore, disputed: groups.length > 1 };
    notBefore = deadline;
    return [target];
  });
}
