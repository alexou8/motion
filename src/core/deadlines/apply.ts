import type { CourseTask, DeadlineDecision, DeadlineReading, DueDate, DueHistoryEntry } from '../domain';
import { parseDueDate } from '../parse/dueDate';
import { isDated, restates } from './compare';
import { isStructured, ledgerOf, readingFromTask, recordReadings, studentReading, type NewReading } from './ledger';
import { dated, reconcileDeadline, sameDeadline, type VerdictOptions } from './verdict';

/** Where readings and decisions are folded back into a stored task. */

/**
 * A date the student typed. They know which zone they mean, so nothing about
 * it is assumed. Null for a day or time that does not exist, including the
 * hour skipped when clocks go forward.
 */
export function dueFromStudent(date: string, time: string | null, options: VerdictOptions): DueDate | null {
  const due = parseDueDate(time ? `${date}T${time}` : date, options.now, options.timeZone);
  if (due.iso === null) return null;
  return { ...due, raw: 'Set by you', zoneEvidence: 'explicit', timeZone: options.timeZone, confidence: 'confirmed' };
}

const DUE_HISTORY_LIMIT = 10;

export function localZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}

const historyEntry = (reading: DeadlineReading): DueHistoryEntry => ({
  iso: reading.due.iso,
  raw: reading.due.raw,
  observedAt: reading.lastObservedAt,
  provenance: reading.provenance,
  confidence: reading.due.confidence,
});

/** The task with the date that applies right now, whatever was last stored. */
export function withCurrentDue(task: CourseTask, options: VerdictOptions): CourseTask {
  const { due } = reconcileDeadline(task, options);
  return due === task.due ? task : { ...task, due };
}

/**
 * Stores a ledger and brings the summary fields older code reads (`due`,
 * `dueHistory`, `dueChangedAt`, `dueConflict`) in line with it.
 */
function withLedger(
  task: CourseTask,
  readings: DeadlineReading[],
  decision: DeadlineDecision | null,
  options: VerdictOptions,
): CourseTask {
  const before = ledgerOf(task).readings;
  const wasOpen = new Set(before.filter((entry) => entry.supersededAt === null).map((entry) => entry.id));
  // A day whose time has since been given was not a different date.
  const sharpened = (entry: DeadlineReading) => {
    const next = readings.find((other) => other.id === entry.supersededBy);
    return next !== undefined && dated(entry) && dated(next) && restates(entry.due, next.due, options.timeZone);
  };
  const closed = readings.filter(
    (entry) => entry.supersededAt !== null && wasOpen.has(entry.id) && isStructured(entry.source) && entry.role === 'due' && !sharpened(entry),
  );
  const next: CourseTask = { ...task, deadlineReadings: readings, deadlineDecision: decision };
  const verdict = reconcileDeadline(next, options);

  const own = decision?.kind === 'correction' ? readings.find((entry) => entry.id === decision.readingId) : undefined;
  const opposing = own && dated(own) && verdict.state === 'conflict'
    ? verdict.groups
        .flatMap((group) => group.readings)
        .filter((entry) => dated(entry) && !sameDeadline(entry, own, options.timeZone))
        .sort((a, b) => b.lastObservedAt.localeCompare(a.lastObservedAt))[0]
    : undefined;

  // Presentation-only differences leave the stored value alone.
  const unchanged = verdict.due.iso === task.due.iso && verdict.due.raw === task.due.raw;
  const moved = closed.length > 0 && verdict.due.iso !== task.due.iso;
  const at = readings.find((entry) => entry.id === closed.at(-1)?.supersededBy)?.firstObservedAt;
  // Kept while a date applies, so withdrawing the only one has something to go back to.
  const undatedDue = verdict.due.iso === null ? undefined : task.due.iso === null ? task.due : task.undatedDue;
  return {
    ...next,
    undatedDue,
    due: unchanged
      ? { ...task.due, ...(verdict.due.lastObservedAt ? { lastObservedAt: verdict.due.lastObservedAt } : {}) }
      : verdict.due,
    dueHistory: [...task.dueHistory, ...closed.map(historyEntry)].slice(-DUE_HISTORY_LIMIT),
    ...(moved && at ? { dueChangedAt: at } : {}),
    dueConflict: opposing ? { observed: historyEntry(opposing) } : null,
  };
}

/** Adds dates read on a page. Never touches the student's decision. */
export function applyReadings(task: CourseTask, incoming: readonly NewReading[], options: VerdictOptions): CourseTask {
  const { readings, decision } = ledgerOf(task);
  return withLedger(task, recordReadings(readings, incoming), decision, options);
}

/** Folds a rescan of the same task into its ledger. */
export function mergeDeadline(existing: CourseTask, incoming: CourseTask, options: VerdictOptions): CourseTask {
  const reading = readingFromTask(incoming);
  const merged = applyReadings(existing, reading ? [reading] : [], options);
  // With no date from anywhere, newer unreadable wording is still worth showing.
  if (incoming.due.iso === null && incoming.due.raw.trim() !== '') {
    if (merged.due.iso === null) return { ...merged, due: incoming.due };
    if (merged.undatedDue) return { ...merged, undatedDue: incoming.due };
  }
  return merged;
}

/** Ids of the readings a decision made now would be weighing. */
export const openReadingIds = (readings: readonly DeadlineReading[]): string[] =>
  readings.filter((entry) => entry.supersededAt === null && entry.standing === 'observed').map((entry) => entry.id);

/**
 * `seen` lists the readings that were on screen. A date that arrived between
 * drawing the panel and the click was not considered, so it is left out of the
 * decision's basis and raises the question again.
 */
export type DeadlineResolution =
  | { kind: 'use-source'; readingId: string; seen: string[] }
  | { kind: 'correct'; due: DueDate; seen: string[] }
  | { kind: 'acknowledge-move'; readingId: string }
  | { kind: 'accept-suggestion'; readingId: string }
  | { kind: 'dismiss-suggestion'; readingId: string }
  | { kind: 'reopen' };

/**
 * Applies one answer from the student. Returns null when it refers to
 * evidence that has changed since the panel drew it, so a stale click never
 * settles a question the student has not seen.
 */
export function resolveDeadline(task: CourseTask, resolution: DeadlineResolution, options: VerdictOptions): CourseTask | null {
  const { readings, decision } = ledgerOf(task);
  const at = options.now.toISOString();
  const find = (id: string, standing: DeadlineReading['standing']) =>
    readings.find((entry) => entry.id === id && entry.standing === standing && entry.supersededAt === null);
  const touch = (next: CourseTask): CourseTask => ({ ...next, updatedAt: at });
  const considered = (after: readonly DeadlineReading[], chosenId: string, seen: readonly string[]) =>
    openReadingIds(after).filter((id) => id === chosenId || seen.includes(id));

  switch (resolution.kind) {
    case 'use-source': {
      const chosen = find(resolution.readingId, 'observed');
      if (!chosen || chosen.role !== 'due') return null;
      // Choosing a date the parser was unsure about is the student vouching
      // for it, so it no longer needs hedging.
      const vouched = readings.map((entry): DeadlineReading => {
        if (entry.id !== chosen.id) return entry;
        const { tentative: _tentative, ...rest } = entry;
        return entry.due.confidence === 'low' ? { ...rest, due: { ...entry.due, confidence: 'medium' } } : rest;
      });
      const next: DeadlineDecision = {
        kind: chosen.source === 'student' ? 'correction' : 'source',
        readingId: chosen.id, decidedAt: at, basis: considered(vouched, chosen.id, resolution.seen),
      };
      return touch(withLedger(task, vouched, next, options));
    }
    case 'correct': {
      if (!isDated(resolution.due)) return null;
      const next = recordReadings(readings, [studentReading(resolution.due, task.provenance, at)]);
      const own = next.find((entry) => entry.source === 'student' && entry.supersededAt === null);
      if (!own) return null;
      return touch({
        ...withLedger(task, next, { kind: 'correction', readingId: own.id, decidedAt: at, basis: considered(next, own.id, resolution.seen) }, options),
        studentEdited: true,
        corrections: [...task.corrections, {
          field: 'due.iso', originalValue: task.due.iso, correctedValue: resolution.due.iso, correctedAt: at,
        }],
      });
    }
    case 'acknowledge-move': {
      const { move } = reconcileDeadline(task, options);
      if (move?.to.id !== resolution.readingId) return null;
      return touch({ ...withLedger(task, readings, decision, options), deadlineMoveSeenAt: move.noticedAt });
    }
    case 'accept-suggestion':
    case 'dismiss-suggestion': {
      const suggestion = find(resolution.readingId, 'suggested');
      if (!suggestion) return null;
      const standing = resolution.kind === 'accept-suggestion' ? 'observed' as const : 'dismissed' as const;
      return touch(withLedger(
        task, readings.map((entry) => (entry.id === suggestion.id ? { ...entry, standing } : entry)), decision, options,
      ));
    }
    case 'reopen': {
      if (!decision) return null;
      // The student's own date is closed with the decision. `corrections`
      // still records that it was made.
      const withdrawn = readings.map((entry): DeadlineReading =>
        entry.source === 'student' && entry.supersededAt === null ? { ...entry, supersededAt: at } : entry);
      return touch(withLedger(task, withdrawn, null, options));
    }
  }
}
