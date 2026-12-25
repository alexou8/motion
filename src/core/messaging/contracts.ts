import { z } from 'zod';
import { courseSchema, courseTaskSchema, dateMentionSchema, MAX_DATE_MENTIONS, MAX_DEADLINE_READINGS, pageContentSchema, pageTypeSchema } from '../domain';
import { SESSION_MESSAGE_SCHEMAS } from './sessionContracts';
import { popupActionSchema } from '../view/popup';
import { DOCUMENT_MESSAGE_SCHEMAS } from '../documents/library';
import {
  reviewTargetRequestSchema,
  snapshotRequestSchema,
} from '../actor/contracts';

/**
 * Typed message contracts between extension contexts.
 *
 * Every message names the role permitted to send it. Shape validation and
 * sender authorization are separate concerns — a schema proves what a message
 * looks like, never who was entitled to send it (see docs/THREAT_MODEL.md T2).
 */

export const senderRoleSchema = z.enum(['content-script', 'extension-ui']);
export type SenderRole = z.infer<typeof senderRoleSchema>;

/** Bounds on anything derived from a page, so a hostile page cannot exhaust storage. */
export const LIMITS = {
  text: 200_000,
  title: 500,
  taskCount: 500,
  linkCount: 300,
  warningCount: 50,
} as const;

const boundedString = (max: number) => z.string().max(max);

/* ---------------- content script -> service worker ---------------- */

export const pageObservedSchema = z.object({
  type: z.literal('page-observed'),
  /** The URL the content script saw. Cross-checked against the real sender. */
  url: z.string().url(),
  pageType: pageTypeSchema,
  title: boundedString(LIMITS.title),
  detectionConfidence: z.enum(['confirmed', 'high', 'medium', 'low']),
  warnings: z.array(boundedString(500)).max(LIMITS.warningCount).default([]),
  /** True when the page looked like a graded attempt; the worker stores nothing. */
  restricted: z.boolean().default(false),
});

export const extractionResultSchema = z.object({
  type: z.literal('extraction-result'),
  requestId: z.string().uuid(),
  url: z.string().url(),
  course: courseSchema.nullable(),
  tasks: z.array(courseTaskSchema).max(LIMITS.taskCount).default([]),
  /** Course text that states a date, matched to coursework by the worker. */
  dateMentions: z.array(dateMentionSchema).max(MAX_DATE_MENTIONS).optional(),
  content: pageContentSchema.nullable(),
  warnings: z.array(boundedString(500)).max(LIMITS.warningCount).default([]),
});

/* ---------------- side panel / options -> service worker ---------------- */

export const requestExtractionSchema = z.object({
  type: z.literal('request-extraction'),
  tabId: z.number().int().nonnegative(),
});
export const scanAllCoursesSchema = z.object({ type: z.literal('scan-all-courses'), tabId: z.number().int().nonnegative().optional() });
export const setDeadlineDiscoveryOptInSchema = z.object({ type: z.literal('set-deadline-discovery-opt-in'), host: z.string().url(), enabled: z.boolean() });
export const prepareWorkspaceSchema = z.object({ type: z.literal('prepare-workspace'), tabId: z.number().int().nonnegative() });
export const askAboutPageSchema = z.object({
  type: z.literal('ask-about-page'),
  tabId: z.number().int().nonnegative(),
  question: z.string().trim().min(1).max(2_000),
  /** Earlier turns of this panel session, oldest first. Never stored. */
  history: z.array(z.object({ role: z.enum(['student', 'motion']), text: z.string().max(4_000) })).max(12).default([]),
});
export const closeWorkspaceSchema = z.object({ type: z.literal('close-workspace'), workflowId: z.string().min(1) });

export const getStateSchema = z.object({ type: z.literal('get-state') });

/** A popup asks for context and invokes only narrow worker-owned intents. */
export const popupContextSchema = z.object({
  type: z.literal('popup-context'),
  tabId: z.number().int().nonnegative(),
});
export const popupCommandSchema = z.object({
  type: z.literal('popup-command'),
  action: popupActionSchema,
  tabId: z.number().int().nonnegative(),
  /** Required only for a worker-selected existing session. */
  sessionId: z.string().min(1).nullable().default(null),
});

export const decideApprovalSchema = z.object({
  type: z.literal('decide-approval'),
  approvalId: z.string().min(1),
  approved: z.boolean(),
});

export const workflowCommandSchema = z.object({
  type: z.literal('workflow-command'),
  workflowId: z.string().min(1),
  command: z.enum(['pause', 'resume', 'retry', 'cancel']),
});

/**
 * Creating a note from text the student selected on a page. The selection is
 * captured by the panel and passed verbatim; the worker never reaches into the
 * page to grab it.
 */
export const createNoteSchema = z.object({
  type: z.literal('create-note'),
  title: boundedString(LIMITS.title),
  courseId: z.string().min(1).nullable().default(null),
  taskId: z.string().min(1).nullable().default(null),
  /** Text the student selected. Stored as plain text, never as HTML. */
  capturedText: boundedString(LIMITS.text),
  sourceUrl: z.string().url(),
  pageTitle: boundedString(LIMITS.title),
  pageType: pageTypeSchema,
});

/**
 * Turn the assignment the student is looking at into a checklist. The worker
 * asks the content script for the instruction text; the panel does not supply
 * it, so a compromised panel cannot inject fabricated requirements.
 */
export const buildChecklistSchema = z.object({
  type: z.literal('build-checklist'),
  tabId: z.number().int().nonnegative(),
  taskId: z.string().min(1).nullable().default(null),
});

/** Check the student's own draft against a stored checklist. */
export const reviewDraftSchema = z.object({
  type: z.literal('review-draft'),
  checklistId: z.string().min(1),
  /** The student's text, which they wrote and pasted in themselves. */
  draft: boundedString(LIMITS.text),
});

export const toggleRequirementSchema = z.object({
  type: z.literal('toggle-requirement'),
  checklistId: z.string().min(1),
  requirementId: z.string().min(1),
  done: z.boolean(),
});

/** Settle what a new reading of the page changed on a checklist item. */
export const reviewRequirementSchema = z.object({
  type: z.literal('review-requirement'),
  checklistId: z.string().min(1),
  requirementId: z.string().min(1),
  decision: z.enum(['keep', 'remove']),
  /** The wording and change on screen. The worker refuses if either has moved on. */
  seen: z.object({ text: z.string().min(1).max(LIMITS.text), noticedAt: z.string().datetime().nullable() }).strict(),
});

/** Add an item the student wrote themselves. */
export const addRequirementSchema = z.object({
  type: z.literal('add-requirement'),
  checklistId: z.string().min(1),
  text: z.string().trim().min(1).max(320),
});

/**
 * Draft coursework for the student to review. The result is always stored as a
 * `generated` note block and always carries its label; there is no path that
 * produces unlabelled text.
 */
export const composeDraftSchema = z.object({
  type: z.literal('compose-draft'),
  kind: z.enum(['outline', 'full-draft', 'section', 'discussion-reply', 'revision']),
  checklistId: z.string().min(1).nullable().default(null),
  title: boundedString(LIMITS.title),
  /** The student's existing text, when revising. Never stored. */
  existingDraft: boundedString(LIMITS.text).optional(),
  studentDirection: boundedString(2_000).optional(),
  targetWords: z.number().int().min(50).max(5_000).optional(),
});

export const modelStatusSchema = z.object({ type: z.literal('model-status') });

export const getChecklistSchema = z.object({
  type: z.literal('get-checklist'),
  checklistId: z.string().min(1),
});

export const correctTaskSchema = z.object({
  type: z.literal('correct-task'),
  taskId: z.string().min(1),
  field: z.enum(['title', 'dueIso', 'weight', 'status']),
  value: z.union([z.string().max(500), z.number(), z.null()]),
});

/** The student's answer about which date is right. The worker checks it still applies. */
const readingIdSchema = z.string().min(1).max(700);
const seenReadingsSchema = z.array(readingIdSchema).max(MAX_DEADLINE_READINGS);
export const deadlineResolutionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('use-source'), readingId: readingIdSchema, seen: seenReadingsSchema }).strict(),
  z.object({
    kind: z.literal('correct'),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).nullable(),
    seen: seenReadingsSchema,
  }).strict(),
  z.object({ kind: z.literal('acknowledge-move'), readingId: readingIdSchema }).strict(),
  z.object({ kind: z.literal('accept-suggestion'), readingId: readingIdSchema }).strict(),
  z.object({ kind: z.literal('dismiss-suggestion'), readingId: readingIdSchema }).strict(),
  z.object({ kind: z.literal('reopen') }).strict(),
]);
export type DeadlineResolutionMessage = z.infer<typeof deadlineResolutionSchema>;

export const resolveDeadlineSchema = z.object({
  type: z.literal('resolve-deadline'),
  taskId: z.string().min(1).max(1_000),
  resolution: deadlineResolutionSchema,
});

/** The student's answer to "did you hand this in?", tied to the evidence it was asked about. */
export const confirmCompletionSchema = z.object({
  type: z.literal('confirm-completion'),
  taskId: z.string().min(1).max(1_000),
  handedIn: z.boolean(),
  /** `statusRevision` of the task as it was shown. */
  seen: z.string().min(1).max(5_000),
}).strict();

/* ---------------- the union ---------------- */

export const messageSchema = z.discriminatedUnion('type', [
  pageObservedSchema,
  extractionResultSchema,
  requestExtractionSchema,
  scanAllCoursesSchema,
  setDeadlineDiscoveryOptInSchema,
  prepareWorkspaceSchema,
  askAboutPageSchema,
  closeWorkspaceSchema,
  getStateSchema,
  popupContextSchema,
  popupCommandSchema,
  decideApprovalSchema,
  workflowCommandSchema,
  correctTaskSchema,
  resolveDeadlineSchema,
  confirmCompletionSchema,
  createNoteSchema,
  buildChecklistSchema,
  reviewDraftSchema,
  toggleRequirementSchema,
  reviewRequirementSchema,
  addRequirementSchema,
  composeDraftSchema,
  modelStatusSchema,
  getChecklistSchema,
  ...DOCUMENT_MESSAGE_SCHEMAS,
  ...SESSION_MESSAGE_SCHEMAS,
]);
export type Message = z.infer<typeof messageSchema>;
export type MessageType = Message['type'];

/**
 * Which role may send which message. A content script runs in a page Motion
 * does not control, so it may only *report* what it saw — it can never command
 * the worker to act, decide an approval, or drive a workflow.
 */
export const ALLOWED_SENDERS: Record<MessageType, readonly SenderRole[]> = {
  'page-observed': ['content-script'],
  'extraction-result': ['content-script'],
  'request-extraction': ['extension-ui'],
  'scan-all-courses': ['extension-ui'],
  'set-deadline-discovery-opt-in': ['extension-ui'],
  'prepare-workspace': ['extension-ui'],
  'ask-about-page': ['extension-ui'],
  'close-workspace': ['extension-ui'],
  'get-state': ['extension-ui'],
  'popup-context': ['extension-ui'],
  'popup-command': ['extension-ui'],
  'decide-approval': ['extension-ui'],
  'workflow-command': ['extension-ui'],
  'correct-task': ['extension-ui'],
  'resolve-deadline': ['extension-ui'],
  'confirm-completion': ['extension-ui'],
  'create-note': ['extension-ui'],
  'build-checklist': ['extension-ui'],
  'review-draft': ['extension-ui'],
  'toggle-requirement': ['extension-ui'],
  'review-requirement': ['extension-ui'],
  'add-requirement': ['extension-ui'],
  'compose-draft': ['extension-ui'],
  'model-status': ['extension-ui'],
  'get-checklist': ['extension-ui'],
  'get-document-sources': ['extension-ui'],
  'begin-document-import': ['extension-ui'],
  'fetch-document': ['extension-ui'],
  'store-document': ['extension-ui'],
  'store-document-local': ['extension-ui'],
  'get-documents': ['extension-ui'],
  'get-document': ['extension-ui'],
  'delete-document': ['extension-ui'],
  'session-create': ['extension-ui'],
  'session-message': ['extension-ui'],
  'session-command': ['extension-ui'],
  'session-select': ['extension-ui'],
  'session-source': ['extension-ui'],
  'session-tab': ['extension-ui'],
  'ai-status': ['extension-ui'],
  'keychain-status': ['extension-ui'],
  'list-provider-models': ['extension-ui'],
  'set-provider-key': ['extension-ui'],
  'forget-provider-key': ['extension-ui'],
  'test-provider': ['extension-ui'],
  'set-ai-preferences': ['extension-ui'],
  'accept-cloud-disclosure': ['extension-ui'],
  'delete-local-data': ['extension-ui'],
};

export function maySend(type: MessageType, role: SenderRole): boolean {
  return ALLOWED_SENDERS[type].includes(role);
}

/**
 * The two instructions the worker may send *into* a page.
 *
 * This direction crosses a context boundary too, so it is a schema rather than
 * a hand-rolled cast: the content script rejects anything that does not match,
 * and neither message carries page data inward.
 */
export const contentRequestSchema = z.union([
  // A UUID, because the result that comes back carries it under the same
  // contract (extractionResult above). Two spellings of the same id would let
  // a request produce a result the schema then rejects.
  z.object({ type: z.literal('motion:extract'), requestId: z.string().uuid().optional() }),
  z.object({ type: z.literal('motion:extract-content') }),
  z.object({ type: z.literal('motion:discover-deadlines') }),
  // Browser actor (ARCH D7): the worker asks for a snapshot of the page's
  // interactive elements, then acts only against handles from that snapshot.
  // These are content-bound requests, validated the same way as the two
  // above — the schemas themselves (see core/actor/contracts.ts) are strict,
  // so a forged extra field never reaches the content script's actor.
  snapshotRequestSchema,
  reviewTargetRequestSchema,
]);
export type ContentRequest = z.infer<typeof contentRequestSchema>;
