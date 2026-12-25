import { z } from 'zod';
import { confidenceSchema, provenanceSchema } from './provenance';

export const taskStatusSchema = z.enum(['todo', 'in-progress', 'submitted', 'graded', 'archived']);
export type TaskStatus = z.infer<typeof taskStatusSchema>;

/**
 * A due date as Motion understands it.
 *
 * LMS pages almost never state a timezone. Rather than silently assuming the
 * browser's zone and presenting a false precision, Motion records what evidence
 * it actually had. `zoneEvidence: 'assumed-local'` is the common case and the
 * UI marks those times as approximate.
 */
export const dueDateSchema = z.object({
  /** Absolute instant, resolved using `zoneEvidence`. Null when unparseable. */
  iso: z.string().datetime().nullable(),
  /** Exact source text, always retained even when parsing succeeds. */
  raw: z.string(),
  zoneEvidence: z.enum(['explicit', 'assumed-local', 'none']),
  /** IANA zone when the page stated one, or the zone that was assumed. */
  timeZone: z.string().optional(),
  /** True when the page gave a date but no clock time. */
  timeAssumed: z.boolean().default(false),
  confidence: confidenceSchema,
  /** When this due date was last (re-)observed on a page, for staleness checks. */
  lastObservedAt: z.string().datetime().optional(),
});
export type DueDate = z.infer<typeof dueDateSchema>;

/* ---------------- completion ---------------- */

/**
 * What one source said about completion. "Nothing recognisable" is not a
 * claim: a page Motion cannot read records no evidence rather than a guess.
 */
export const statusClaimSchema = z.enum([
  'submitted',
  'graded',
  'in-progress',
  'not-submitted',
  'reopened',
]);
export type StatusClaim = z.infer<typeof statusClaimSchema>;

export const statusEvidenceSchema = z.object({
  claim: statusClaimSchema,
  /** The exact wording the claim was read from. */
  raw: z.string().max(300),
  source: z.enum(['lms-page', 'lms-api', 'student']),
  provenance: provenanceSchema.optional(),
  observedAt: z.string().datetime(),
});
export type StatusEvidence = z.infer<typeof statusEvidenceSchema>;
export const MAX_STATUS_EVIDENCE = 10;

/** A completion Motion holds without evidence, and will not act on until asked. */
export const statusReviewSchema = z.object({
  reason: z.literal('unverified-completion'),
  flaggedAt: z.string().datetime(),
});
export type StatusReview = z.infer<typeof statusReviewSchema>;

/* ---------------- deadlines ---------------- */

export const deadlineSourceSchema = z.enum([
  /** The due date Brightspace shows on an assignment, quiz or discussion page. */
  'assignment-page',
  /** The course calendar, on the page or through the opt-in course scan. */
  'calendar',
  /** Prose or a table on a content page, or an assignment's own instructions. */
  'content',
  'announcement',
  'student',
]);
export type DeadlineSource = z.infer<typeof deadlineSourceSchema>;

/**
 * One date, as one source stated it.
 *
 * Readings are never merged or overwritten by another source. A source that
 * changes its mind gets a new reading, and the old one is closed with
 * `supersededAt`, which is what makes "this date moved" something Motion can
 * show rather than infer.
 */
export const deadlineReadingSchema = z.object({
  id: z.string().min(1).max(700),
  source: deadlineSourceSchema,
  /** The place that can replace this reading: the LMS field, or one page's text. */
  channel: z.string().min(1).max(600),
  /** An availability window closing is worth showing, but is not a deadline. */
  role: z.enum(['due', 'availability-end']),
  /** `suggested` readings are offered to the student and never applied. */
  standing: z.enum(['observed', 'suggested', 'dismissed']),
  /** A later, less certain reading of the same source. Shown, never applied. */
  tentative: z.boolean().optional(),
  due: dueDateSchema,
  /** Why text was matched to this task, in words the panel can show. */
  match: z.string().max(200).optional(),
  provenance: provenanceSchema,
  firstObservedAt: z.string().datetime(),
  lastObservedAt: z.string().datetime(),
  supersededAt: z.string().datetime().nullable().default(null),
  supersededBy: z.string().nullable().default(null),
});
export type DeadlineReading = z.infer<typeof deadlineReadingSchema>;
export const MAX_DEADLINE_READINGS = 60;

/** The student's answer to "which date is right?". */
export const deadlineDecisionSchema = z.object({
  kind: z.enum(['source', 'correction']),
  readingId: z.string().min(1),
  decidedAt: z.string().datetime(),
  /**
   * The readings on screen when the student decided. Anything read later with
   * a different date is new information and reopens the question.
   */
  basis: z.array(z.string()).max(MAX_DEADLINE_READINGS),
});
export type DeadlineDecision = z.infer<typeof deadlineDecisionSchema>;

export const MAX_DATE_MENTIONS = 100;

/**
 * A piece of course text with a date in it, before anyone decides what the
 * date is about. The adapter reports it as written; src/core/deadlines does
 * the matching.
 */
export const dateMentionSchema = z.object({
  text: z.string().min(1).max(600),
  courseId: z.string().min(1).max(200),
  /** The heading it stands under, such as an announcement's title. */
  heading: z.string().max(300).optional(),
  /** Links inside the text that lead to known kinds of coursework. */
  links: z.array(z.object({ taskId: z.string().min(1).max(500), label: z.string().max(300) }).strict()).max(20),
  /** Set when the text is on one item's own page. */
  ownTaskId: z.string().max(500).optional(),
  provenance: provenanceSchema,
}).strict();
export type DateMention = z.infer<typeof dateMentionSchema>;
