import { courseTaskSchema, type CourseTask, type StatusEvidence } from '../domain';
import { ledgerFromLegacy } from '../deadlines';
import { isComplete } from '../status';

/**
 * Upgrades one stored task to schema v5, where dates and completion are kept
 * as evidence.
 *
 * Before v5 a row reading "Not submitted" could be stored as submitted, and
 * nothing recorded what the page had said. Those rows look exactly like
 * genuine submissions, so a completion is kept as fact only where the row
 * still shows who said so. The rest are flagged: they keep their status, but
 * Motion keeps reminding and asks. The next visit to the page settles them.
 */
export function migrateTaskEvidence(raw: unknown, at: string): CourseTask | null {
  const parsed = courseTaskSchema.safeParse(raw);
  // Unreadable rows are left alone; the repository already reports them.
  if (!parsed.success || parsed.data.deadlineReadings !== undefined) return null;
  const task = parsed.data;
  const { readings, decision } = ledgerFromLegacy(task);
  // Before v5 a corrected row kept the page's own text beside the student's date.
  const wasUndated = task.due.iso !== null && task.corrections.find((entry) => entry.field === 'due.iso')?.originalValue === null;
  const next: CourseTask = {
    ...task,
    deadlineReadings: readings,
    deadlineDecision: decision,
    ...(wasUndated ? { undatedDue: { iso: null, raw: task.due.raw, zoneEvidence: 'none', timeAssumed: false, confidence: 'low' } } : {}),
  };
  if (!isComplete(task.status) || task.statusEvidence?.length) return next;

  const evidence = completionOnRecord(task);
  return evidence
    ? { ...next, statusEvidence: [evidence], statusReview: null }
    : { ...next, statusEvidence: [], statusReview: { reason: 'unverified-completion', flaggedAt: at } };
}

function completionOnRecord(task: CourseTask): StatusEvidence | null {
  const claim = task.status === 'graded' ? 'graded' as const : 'submitted' as const;
  const correction = [...task.corrections].reverse().find((entry) => entry.field === 'status');
  if (correction?.correctedValue === task.status)
    return { claim, raw: 'You told Motion', source: 'student', observedAt: correction.correctedAt };
  // The course scan reads an explicit flag, not wording. A row that has been
  // merged since could have taken its status from a page instead.
  if (task.provenance.strategy === 'lms-api' && task.createdAt === task.updatedAt)
    return { claim, raw: '', source: 'lms-api', provenance: task.provenance, observedAt: task.updatedAt };
  return null;
}
