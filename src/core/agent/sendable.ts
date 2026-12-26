import { leavesOutDrafts, type CourseTask } from '../domain';
import type { SessionSource } from '../session';

/**
 * What stored material may go to a model.
 *
 * Earlier versions could read the student's own draft as a page's title or
 * text. Those records stay as they are for the student, but a model is not sent
 * what they say until the page has been read again.
 */
export const isSendable = (source: SessionSource): boolean =>
  !source.excluded && leavesOutDrafts(source.extractionVersion);

/** The task's title, or null when an earlier version read it off a page. */
export function sendableTitle(task: CourseTask): string | null {
  const known = task.manual
    || leavesOutDrafts(task.provenance.extractionVersion)
    || task.corrections.some(({ field }) => field === 'title')
    // Brightspace's own calendar and list data never held page text.
    || (task.provenance.strategy === 'lms-api' && !task.studentEdited);
  return known ? task.title : null;
}
