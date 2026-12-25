import { z } from 'zod';

/**
 * Contracts for Motion's typed browser actor (VISION §8, §9, §22; ARCH D7).
 *
 * The model never supplies a selector, a URL, or a script — every request
 * references an element by an opaque `handle` drawn from a specific,
 * previously issued `snapshotId`. There is no field anywhere in this file
 * that lets a request carry arbitrary DOM-reaching data: schemas are `.strict()`
 * so a forged extra field (e.g. `selector`, `script`) fails validation rather
 * than being silently dropped and possibly honoured downstream.
 */

/** Longest a fill value may be. Generous for an essay paragraph, bounded against abuse. */
export const MAX_FILL_VALUE_LENGTH = 20_000;

/** Longest an accessible label may be once computed. */
export const MAX_LABEL_LENGTH = 200;

/** Most interactive elements a single snapshot will describe. */
export const MAX_SNAPSHOT_ELEMENTS = 150;

/* ---------------- snapshot ---------------- */

export const snapshotRequestSchema = z
  .object({
    type: z.literal('motion:snapshot'),
  })
  .strict();
export type SnapshotRequest = z.infer<typeof snapshotRequestSchema>;

export const elementRoleSchema = z.enum([
  'link',
  'button',
  'textbox',
  'combobox',
  'checkbox',
  'radio',
  'tab',
  'menuitem',
  'other',
]);
export type ElementRole = z.infer<typeof elementRoleSchema>;

export const elementDescriptorSchema = z
  .object({
    /** Opaque per-snapshot reference. Never a selector, never stable across snapshots. */
    handle: z.string().min(1),
    role: elementRoleSchema,
    tag: z.string().min(1),
    /** `input` type, when the tag is `input`. */
    type: z.string().optional(),
    /** Accessible label, bounded and computed — never raw innerHTML. */
    label: z.string().max(MAX_LABEL_LENGTH),
    name: z.string().max(MAX_LABEL_LENGTH).optional(),
    disabled: z.boolean(),
    /** Present only on elements inside a <form>, for consequence classification. */
    formMethod: z.string().optional(),
    formActionPath: z.string().optional(),
    /** Present only for links; same-origin already enforced by the actor. */
    href: z.string().url().optional(),
  })
  .strict();
export type ElementDescriptor = z.infer<typeof elementDescriptorSchema>;

export const snapshotResultSchema = z
  .object({
    snapshotId: z.string().min(1),
    url: z.string().url(),
    elements: z.array(elementDescriptorSchema).max(MAX_SNAPSHOT_ELEMENTS),
    /**
     * Set by the content script itself when the page is a restricted
     * assessment at capture time. `elements` is always empty in that case —
     * the verdict and the capture are the same atomic call, so no control
     * label from a restricted page is ever produced for the worker to relay
     * into a provider prompt.
     */
    restricted: z.boolean().optional(),
  })
  .strict();
export type SnapshotResult = z.infer<typeof snapshotResultSchema>;

/* ---------------- what an approval was given for ---------------- */

/**
 * A fingerprint of the control a student was asked about, taken from the live
 * page when the question was asked and compared again at the instant of acting.
 *
 * A handle only says "the same element". The page can give that element a new
 * label, point its form somewhere else or change what the form would send, and
 * the student approved the thing as it was, not the element.
 */
export const reviewedTargetSchema = z
  .object({
    /** What Motion would do to it. */
    request: z.enum(['click', 'fill', 'select', 'toggle']),
    origin: z.string().max(300),
    /** The course page, by course and item id, without view parameters. */
    page: z.string().max(2_000),
    role: elementRoleSchema,
    tag: z.string().min(1).max(100),
    type: z.string().max(100).optional(),
    label: z.string().max(MAX_LABEL_LENGTH),
    name: z.string().max(MAX_LABEL_LENGTH).optional(),
    formMethod: z.string().max(20).optional(),
    /** Where the form, or the link, goes, with the course and item it names. */
    destination: z.string().max(2_000).optional(),
    /** A digest of the values the action would send or replace. Never the values. */
    contents: z.string().max(100),
  })
  .strict();
export type ReviewedTarget = z.infer<typeof reviewedTargetSchema>;

export const reviewTargetRequestSchema = z
  .object({
    type: z.literal('motion:review-target'),
    snapshotId: z.string().min(1),
    handle: z.string().min(1),
    request: reviewedTargetSchema.shape.request,
  })
  .strict();

/** The most answers a question lists. A form with more is not put to the student at all. */
export const MAX_SENT_ENTRIES = 200;
/** The most hidden entries named one by one. The rest are counted. */
export const MAX_SENT_HIDDEN = 20;
export const MAX_SENT_PREVIEW = 300;

/**
 * One thing a click would send, for the student to read before answering. It is
 * kept apart from the fingerprint, and only while the question is open.
 */
export const sentEntrySchema = z
  .object({
    name: z.string().max(200),
    /** `hidden` and `unreadable` say that something is sent, never what. */
    kind: z.enum(['text', 'file', 'button', 'editor', 'hidden', 'unreadable']),
    value: z.string().max(MAX_SENT_PREVIEW),
    /** The full length, when `value` is only the start. */
    length: z.number().int().nonnegative().optional(),
  })
  .strict();
export type SentEntry = z.infer<typeof sentEntrySchema>;

export const reviewTargetResultSchema = z.discriminatedUnion('ok', [
  z.object({
    ok: z.literal(true),
    target: reviewedTargetSchema,
    sends: z.array(sentEntrySchema).max(MAX_SENT_ENTRIES + MAX_SENT_HIDDEN).optional(),
    /** Hidden entries that `sends` does not name. */
    sendsMore: z.number().int().positive().optional(),
  }).strict(),
  z.object({ ok: z.literal(false), message: z.string().max(500) }).strict(),
]);
export type ReviewTargetResult = z.infer<typeof reviewTargetResultSchema>;

/** What differs, in words for the student, or null when nothing does. */
export function changeSinceReview(reviewed: ReviewedTarget, live: ReviewedTarget): string | null {
  if (reviewed.origin !== live.origin || reviewed.page !== live.page) return 'the tab is now on a different page';
  if (reviewed.label !== live.label) return `the control now says \u201c${live.label || 'nothing'}\u201d`;
  if (reviewed.destination !== live.destination || reviewed.formMethod !== live.formMethod)
    return 'it now sends to a different place';
  if (reviewed.contents !== live.contents) return 'what it would send has changed';
  const rest = ['request', 'role', 'tag', 'type', 'name'] as const;
  return rest.some((key) => reviewed[key] !== live[key]) ? 'it is now a different kind of control' : null;
}

/* ---------------- act ---------------- */

/**
 * Every action variant carries only `snapshotId` + `handle` (+ the minimal
 * value the action needs) — never a selector, script, url, or arbitrary
 * attribute. `.strict()` on each variant rejects a request smuggling extra
 * fields, so a forged `selector`/`script` property fails validation rather
 * than being ignored.
 */
const targetFields = {
  snapshotId: z.string().min(1),
  handle: z.string().min(1),
};

export const clickActionSchema = z
  .object({
    type: z.literal('click'),
    ...targetFields,
  })
  .strict();

export const fillActionSchema = z
  .object({
    type: z.literal('fill'),
    ...targetFields,
    value: z.string().max(MAX_FILL_VALUE_LENGTH),
  })
  .strict();

export const selectActionSchema = z
  .object({
    type: z.literal('select'),
    ...targetFields,
    value: z.string().max(MAX_FILL_VALUE_LENGTH),
  })
  .strict();

export const toggleActionSchema = z
  .object({
    type: z.literal('toggle'),
    ...targetFields,
    checked: z.boolean(),
  })
  .strict();

export const scrollToActionSchema = z
  .object({
    type: z.literal('scrollTo'),
    ...targetFields,
  })
  .strict();

export const focusActionSchema = z
  .object({
    type: z.literal('focus'),
    ...targetFields,
  })
  .strict();

export const actRequestSchema = z.discriminatedUnion('type', [
  clickActionSchema,
  fillActionSchema,
  selectActionSchema,
  toggleActionSchema,
  scrollToActionSchema,
  focusActionSchema,
]);
export type ActRequest = z.infer<typeof actRequestSchema>;
export type ActActionType = ActRequest['type'];

export const ACTOR_PORT_NAME = 'motion-actor';

/** A target-bound, one-shot capability issued by the worker for page actions. */
export const actorAuthorizationSchema = z.object({
  nonce: z.string().uuid(),
  consequentialCapability: z.string().uuid().optional(),
  /** What the student approved. The actor acts only if the page still matches it. */
  reviewed: reviewedTargetSchema.optional(),
}).strict().refine(
  (value) => value.consequentialCapability === undefined || value.reviewed !== undefined,
  'A consequential action must say what was reviewed.',
);
export type ActorAuthorization = z.infer<typeof actorAuthorizationSchema>;

export const authorizedActorRequestSchema = z.discriminatedUnion('type', [
  clickActionSchema.extend({ authorization: actorAuthorizationSchema, showOnPagePointer: z.boolean().default(true) }),
  fillActionSchema.extend({ authorization: actorAuthorizationSchema, showOnPagePointer: z.boolean().default(true) }),
  selectActionSchema.extend({ authorization: actorAuthorizationSchema, showOnPagePointer: z.boolean().default(true) }),
  toggleActionSchema.extend({ authorization: actorAuthorizationSchema, showOnPagePointer: z.boolean().default(true) }),
  scrollToActionSchema.extend({ authorization: actorAuthorizationSchema, showOnPagePointer: z.boolean().default(true) }),
  focusActionSchema.extend({ authorization: actorAuthorizationSchema, showOnPagePointer: z.boolean().default(true) }),
]);
export type AuthorizedActorRequest = z.infer<typeof authorizedActorRequestSchema>;

/* ---------------- act result ---------------- */

export const actErrorCodeSchema = z.enum([
  'stale-snapshot',
  'unknown-handle',
  'not-connected',
  'not-visible',
  'disabled',
  'refused-input-type',
  'refused-restricted-context',
  'refused-consequential',
  'refused-navigation',
  /** The page no longer matches what the student approved. */
  'changed-since-review',
  'invalid-option',
  'internal-error',
]);
export type ActErrorCode = z.infer<typeof actErrorCodeSchema>;

/**
 * Evidence of what the actor actually did, returned whether the action
 * succeeded or was refused, so the worker (and the student) can see the
 * before/after state rather than trusting a bare boolean.
 */
export const actEvidenceSchema = z
  .object({
    descriptor: elementDescriptorSchema.optional(),
    before: z.string().max(MAX_FILL_VALUE_LENGTH).optional(),
    after: z.string().max(MAX_FILL_VALUE_LENGTH).optional(),
    urlAfter: z.string().url().optional(),
  })
  .strict();
export type ActEvidence = z.infer<typeof actEvidenceSchema>;

export const actResultSchema = z
  .discriminatedUnion('ok', [
    z
      .object({
        ok: z.literal(true),
        evidence: actEvidenceSchema,
      })
      .strict(),
    z
      .object({
        ok: z.literal(false),
        error: actErrorCodeSchema,
        message: z.string().max(500),
        evidence: actEvidenceSchema.optional(),
      })
      .strict(),
  ]);

export const actorPortRequestSchema = z.object({
  type: z.literal('motion:act'),
  requestId: z.string().uuid(),
  request: authorizedActorRequestSchema,
}).strict();

export const actorPortResponseSchema = z.object({
  type: z.literal('motion:act-result'),
  requestId: z.string().uuid(),
  result: actResultSchema,
}).strict();
export type ActResult = z.infer<typeof actResultSchema>;
