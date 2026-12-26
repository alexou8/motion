import { agentSessionSchema } from '../session';
import type { AgentSession } from '../session';
import { courseLinkSchema } from '../graph';
import { STORE } from './schema';
import { Repository } from './repository';
import type { CourseTask } from '../domain';
import { courseTaskSchema } from '../domain';
import { localZone, mergeDeadline, readingFromTask, recordReadings } from '../deadlines';
import { reconcileStatus } from '../status';

/**
 * Combines an extracted row with a stored task, field by field.
 *
 * Each field has its own rule because each has its own evidence: completion is
 * reconciled from what was said about it (src/core/status), the deadline from
 * every date on record (src/core/deadlines), and a corrected title or weight
 * simply stays corrected. Correcting one field never freezes another.
 */
export function mergeExtractedTask(existing: CourseTask | null, incoming: CourseTask): CourseTask {
  if (!existing) {
    const reading = readingFromTask(incoming);
    return { ...incoming, deadlineReadings: reading ? recordReadings([], [reading]) : [] };
  }

  const ownsText = existing.studentEdited
    && (existing.corrections.length === 0 || existing.corrections.some(({ field }) => field === 'title' || field === 'weight'));
  // A title that is kept is still the one an earlier reading found, whatever the rest was read by.
  const keepsReadTitle = ownsText && !existing.corrections.some(({ field }) => field === 'title');
  const deadline = mergeDeadline(existing, incoming, { now: new Date(incoming.updatedAt), timeZone: localZone() });

  return {
    ...incoming,
    ...reconcileStatus(existing, incoming),
    ...(keepsReadTitle ? { provenance: { ...incoming.provenance,
      extractionVersion: Math.min(existing.provenance.extractionVersion, incoming.provenance.extractionVersion) } } : {}),
    title: ownsText ? existing.title : incoming.title,
    weight: ownsText ? existing.weight : incoming.weight,
    due: deadline.due,
    dueHistory: deadline.dueHistory,
    dueChangedAt: deadline.dueChangedAt,
    dueConflict: deadline.dueConflict,
    deadlineReadings: deadline.deadlineReadings,
    deadlineDecision: deadline.deadlineDecision,
    deadlineMoveSeenAt: existing.deadlineMoveSeenAt,
    undatedDue: deadline.undatedDue,
    corrections: existing.corrections,
    studentEdited: existing.studentEdited,
    createdAt: existing.createdAt,
  };
}

/** Typed repository over the `sessions` store, validating on every read/write. */
export function sessionRepository(db: IDBDatabase) {
  return new Repository(db, STORE.sessions, agentSessionSchema);
}

/**
 * Atomically update one AgentSession.
 *
 * The read, mutation and write intentionally share one IndexedDB transaction.
 * IndexedDB serializes concurrent readwrite transactions for this store, so a
 * second worker observes the first worker's revision rather than overwriting
 * it with a stale read-modify-write result.
 */
export function updateSession(
  db: IDBDatabase,
  id: string,
  mutator: (session: AgentSession) => AgentSession | null,
): Promise<AgentSession | null> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE.sessions, 'readwrite');
    const store = transaction.objectStore(STORE.sessions);
    let intentionalAbort = false;
    let result: AgentSession | null = null;
    let failure: unknown = null;

    const request = store.get(id);
    request.onerror = () => {
      failure = request.error ?? new Error('Failed to read session.');
      transaction.abort();
    };
    request.onsuccess = () => {
      const parsed = agentSessionSchema.safeParse(request.result);
      if (!parsed.success) {
        intentionalAbort = true;
        transaction.abort();
        return;
      }

      let next: AgentSession | null;
      try {
        next = mutator(parsed.data);
      } catch (error) {
        failure = error;
        transaction.abort();
        return;
      }
      if (next === null) {
        intentionalAbort = true;
        transaction.abort();
        return;
      }

      try {
        result = agentSessionSchema.parse({
          ...next,
          revision: parsed.data.revision + 1,
        });
        store.put(result);
      } catch (error) {
        failure = error;
        transaction.abort();
      }
    };

    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => {
      if (failure) reject(failure);
      else reject(transaction.error ?? new Error('Session transaction failed.'));
    };
    transaction.onabort = () => {
      if (failure) reject(failure);
      else if (intentionalAbort) resolve(null);
      else reject(transaction.error ?? new Error('Session transaction aborted.'));
    };
  });
}

/**
 * Atomically modifies one task. Task rescans and student corrections share
 * this primitive so either writer sees the other's committed record.
 */
export function updateTask(
  db: IDBDatabase,
  id: string,
  mutator: (task: CourseTask) => CourseTask | null,
): Promise<CourseTask | null> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE.tasks, 'readwrite');
    const store = transaction.objectStore(STORE.tasks);
    let result: CourseTask | null = null;
    let intentionalAbort = false;
    let failure: unknown = null;
    const request = store.get(id);
    request.onerror = () => { failure = request.error ?? new Error('Failed to read task.'); transaction.abort(); };
    request.onsuccess = () => {
      const parsed = courseTaskSchema.safeParse(request.result);
      if (!parsed.success) { intentionalAbort = true; transaction.abort(); return; }
      try {
        const next = mutator(parsed.data);
        if (!next) { intentionalAbort = true; transaction.abort(); return; }
        result = courseTaskSchema.parse(next);
        store.put(result);
      } catch (error) { failure = error; transaction.abort(); }
    };
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(failure ?? transaction.error ?? new Error('Task transaction failed.'));
    transaction.onabort = () => intentionalAbort ? resolve(null) : reject(failure ?? transaction.error ?? new Error('Task transaction aborted.'));
  });
}

type RepointableEndpoint = { kind?: unknown; id?: unknown };
type RepointableRow = { taskId?: unknown; from?: RepointableEndpoint; to?: RepointableEndpoint };

function repointedRow(row: RepointableRow, fromId: string, toId: string): RepointableRow {
  const next: RepointableRow = { ...row };
  if (next.taskId === fromId) next.taskId = toId;
  if (next.from && next.from.kind === 'task' && next.from.id === fromId) next.from = { ...next.from, id: toId };
  if (next.to && next.to.kind === 'task' && next.to.id === fromId) next.to = { ...next.to, id: toId };
  return next;
}

/**
 * Re-points every note, checklist and course-link that referenced `fromId` at
 * `toId`, inside the caller's transaction. Used when a legacy task row is
 * folded into its canonical id (D-ID), so a note taken before the migration
 * does not stay attached to the archived tombstone.
 */
function repointTaskDependents(transaction: IDBTransaction, fromId: string, toId: string): void {
  for (const storeName of [STORE.notes, STORE.checklists, STORE.sessions] as const) {
    const store = transaction.objectStore(storeName);
    const index = store.index('byTask');
    const cursorRequest = index.openCursor(IDBKeyRange.only(fromId));
    cursorRequest.onsuccess = () => {
      const cursor = cursorRequest.result;
      if (!cursor) return;
      const row = cursor.value as RepointableRow;
      const next = repointedRow(row, fromId, toId);
      if (storeName === STORE.sessions) {
        const session = agentSessionSchema.parse({
          ...next,
          revision: ((row as { revision?: number }).revision ?? 0) + 1,
          updatedAt: new Date().toISOString(),
        });
        cursor.update(session);
      } else cursor.update(next);
      cursor.continue();
    };
  }
  // Course links can reference a task only through `from`/`to` while their
  // nullable taskId remains unset, so the byTask index is insufficient.
  const links = transaction.objectStore(STORE.courseLinks);
  const linkCursor = links.openCursor();
  linkCursor.onsuccess = () => {
    const cursor = linkCursor.result;
    if (!cursor) return;
    const row = cursor.value as RepointableRow;
    const next = repointedRow(row, fromId, toId);
    if (JSON.stringify(next) !== JSON.stringify(row)) cursor.update(next);
    cursor.continue();
  };
}

/**
 * Merges an extracted task and any single legacy row inside one readwrite
 * transaction. The course-index read and both writes deliberately share the
 * transaction so a concurrent correction cannot be clobbered between lookup
 * and put, including while an old URL id is being folded into the new id.
 *
 * Dependents (notes, checklists, course links) are re-pointed at the
 * canonical id in the same transaction. A tombstone — a row already archived
 * by a previous fold, recognisable by its `migratedTo` pointer — is never
 * un-archived by a later exact-id hit; the merge is redirected onto the
 * canonical row instead (D-ID).
 */
export function upsertExtractedTask(
  db: IDBDatabase,
  incoming: CourseTask,
  isLegacyMatch: (candidate: CourseTask, incoming: CourseTask) => boolean,
): Promise<{ task: CourseTask; migrated: boolean; migratedFromId: string | null }> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction([STORE.tasks, STORE.notes, STORE.checklists, STORE.courseLinks, STORE.sessions], 'readwrite');
    const store = transaction.objectStore(STORE.tasks);
    let result: { task: CourseTask; migrated: boolean; migratedFromId: string | null } | null = null;
    let failure: unknown = null;
    const request = store.index('byCourse').getAll(incoming.courseId);
    request.onerror = () => { failure = request.error ?? new Error('Failed to read course tasks.'); transaction.abort(); };
    request.onsuccess = () => {
      try {
        const candidates = (request.result as unknown[])
          .map((row) => courseTaskSchema.safeParse(row))
          .flatMap((parsed) => parsed.success ? [parsed.data] : []);
        const existing = candidates.find((candidate) => candidate.id === incoming.id) ?? null;

        // A later scan reproduced a legacy id that was already folded once.
        // Never resurrect the tombstone: redirect the merge onto whatever it
        // was migrated into, and leave the tombstone archived.
        if (existing?.archived && existing.migratedTo) {
          const canonicalId = existing.migratedTo;
          const canonicalRow = candidates.find((candidate) => candidate.id === canonicalId) ?? null;
          const merged = mergeExtractedTask(canonicalRow, { ...incoming, id: canonicalId });
          const task = courseTaskSchema.parse(merged);
          store.put(task);
          result = { task, migrated: false, migratedFromId: null };
          return;
        }

        const legacyCandidates = existing ? [] : candidates.filter((candidate) => isLegacyMatch(candidate, incoming));
        const legacy = legacyCandidates.length === 1 ? legacyCandidates[0]! : null;
        const merged = mergeExtractedTask(existing ?? legacy, incoming);
        const task = courseTaskSchema.parse(merged);
        store.put(task);
        if (legacy) {
          store.put(courseTaskSchema.parse({ ...legacy, archived: true, migratedTo: task.id, updatedAt: incoming.updatedAt }));
          if (legacy.id !== task.id) repointTaskDependents(transaction, legacy.id, task.id);
        }
        result = { task, migrated: legacy !== null, migratedFromId: legacy ? legacy.id : null };
      } catch (error) { failure = error; transaction.abort(); }
    };
    transaction.oncomplete = () => result ? resolve(result) : reject(new Error('Task transaction completed without a result.'));
    transaction.onerror = () => reject(failure ?? transaction.error ?? new Error('Task transaction failed.'));
    transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('Task transaction aborted.'));
  });
}

/** Typed repository over the `courseLinks` store, validating on every read/write. */
export function courseLinkRepository(db: IDBDatabase) {
  return new Repository(db, STORE.courseLinks, courseLinkSchema);
}
