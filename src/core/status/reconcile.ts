import {
  MAX_STATUS_EVIDENCE,
  type CourseTask,
  type StatusClaim,
  type StatusEvidence,
  type TaskStatus,
} from '../domain';

/**
 * Turns completion evidence into a task status.
 *
 * Two asymmetries are deliberate. Showing finished work as unfinished costs a
 * redundant reminder; showing unfinished work as finished costs the
 * assignment. And "Motion could not tell" is not evidence of anything, so it
 * never changes a status in either direction.
 */

const COMPLETE: readonly TaskStatus[] = ['submitted', 'graded'];

export function isComplete(status: TaskStatus): boolean {
  return COMPLETE.includes(status);
}

/** Whether Motion may stop reminding: complete, and with something to back it. */
export function completionIsTrusted(task: Pick<CourseTask, 'status' | 'statusReview'>): boolean {
  return task.status === 'archived' || (isComplete(task.status) && !task.statusReview);
}

export function statusForClaim(claim: StatusClaim): TaskStatus {
  if (claim === 'submitted' || claim === 'graded' || claim === 'in-progress') return claim;
  return 'todo';
}

/**
 * An item's own page is generated for that item; a list row or calendar entry
 * summarises it and is the one that lags. Higher wins when they disagree.
 */
function authority(evidence: StatusEvidence): number {
  if (evidence.source === 'student') return 3;
  return evidence.provenance?.pageType === 'assignment' ? 2 : 1;
}

function record(log: readonly StatusEvidence[], entry: StatusEvidence): StatusEvidence[] {
  const same = (candidate: StatusEvidence) =>
    candidate.claim === entry.claim &&
    candidate.source === entry.source &&
    candidate.provenance?.pageType === entry.provenance?.pageType;
  return [...log.filter((candidate) => !same(candidate)), entry]
    .sort((a, b) => a.observedAt.localeCompare(b.observedAt))
    .slice(-MAX_STATUS_EVIDENCE);
}

type StatusFields = Pick<CourseTask, 'status' | 'statusEvidence' | 'statusReview'>;

/** The evidence an extracted row carries. Unknown wording carries none. */
function evidenceFrom(incoming: CourseTask): StatusEvidence | null {
  const stated = incoming.statusEvidence?.at(-1);
  if (stated) return stated;
  // A row can only claim completion by saying so; `todo` is also what a row
  // with no recognisable status looks like, so it is not evidence.
  if (incoming.status !== 'submitted' && incoming.status !== 'graded' && incoming.status !== 'in-progress')
    return null;
  return {
    claim: incoming.status,
    raw: '',
    source: incoming.provenance.strategy === 'lms-api' ? 'lms-api' : 'lms-page',
    provenance: incoming.provenance,
    observedAt: incoming.updatedAt,
  };
}

/** Reconciles a rescan's completion evidence with what is already known. */
export function reconcileStatus(existing: CourseTask, incoming: CourseTask): StatusFields {
  const log = existing.statusEvidence ?? [];
  const keep = (statusEvidence = log): StatusFields => ({
    status: existing.status,
    statusEvidence,
    statusReview: existing.statusReview ?? null,
  });

  const evidence = evidenceFrom(incoming);
  if (!evidence) return keep();

  const correction = [...existing.corrections].reverse().find((entry) => entry.field === 'status');
  const next = record(log, evidence);
  const settle = (status: TaskStatus): StatusFields => ({
    status,
    statusEvidence: next,
    statusReview: null,
  });

  if (existing.status === 'archived') return keep(next);
  // The student outranks anything the LMS had already said when they decided.
  if (correction && evidence.observedAt <= correction.correctedAt) return keep(next);

  if (evidence.claim === 'submitted' || evidence.claim === 'graded') {
    const reopenedSince = log.some(
      (entry) =>
        (entry.claim === 'reopened' || entry.claim === 'not-submitted') &&
        entry.observedAt > evidence.observedAt &&
        authority(entry) >= authority(evidence),
    );
    if (reopenedSince) return keep(next);
    return settle(existing.status === 'graded' ? 'graded' : evidence.claim);
  }

  const backing = [...log]
    .reverse()
    .find((entry) => entry.claim === 'submitted' || entry.claim === 'graded');
  const newer = !backing || evidence.observedAt > backing.observedAt;

  if (evidence.claim === 'reopened') return newer ? settle('todo') : keep(next);

  if (evidence.claim === 'not-submitted') {
    if (correction) return keep(next);
    if (!isComplete(existing.status)) {
      return { ...settle(existing.status) };
    }
    // A list row loaded before the student submitted still says "Not
    // submitted". It may only undo a completion it has the standing to undo.
    return newer && (!backing || authority(evidence) >= authority(backing)) ? settle('todo') : keep(next);
  }

  // A new attempt on something already finished does not unfinish it.
  if (correction || isComplete(existing.status)) return keep(next);
  return settle('in-progress');
}

/** The student's own answer: the last word until newer LMS evidence arrives. */
export function studentStatus(task: CourseTask, status: TaskStatus, at: string): StatusFields {
  const claim: StatusClaim =
    status === 'submitted' || status === 'graded' || status === 'in-progress' ? status : 'not-submitted';
  return {
    status,
    statusEvidence: record(task.statusEvidence ?? [], {
      claim,
      raw: 'You told Motion',
      source: 'student',
      observedAt: at,
    }),
    statusReview: null,
  };
}
