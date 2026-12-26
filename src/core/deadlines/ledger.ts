import {
  MAX_DEADLINE_READINGS,
  type CourseTask,
  type DeadlineDecision,
  type DeadlineReading,
  type DeadlineSource,
  type DueDate,
  type Provenance,
} from '../domain';
import { isDated, restates, suppliesTime } from './compare';
import { usableZone } from './civil';

/**
 * The record of what each source said, and when.
 *
 * Only this module writes readings. It never decides which date is right; that
 * is `verdict.ts`, computed from these rows each time, so changing a rule never
 * needs a data migration.
 */

/** A date just read, before it has a place in the ledger. */
export type NewReading = Pick<DeadlineReading, 'source' | 'channel' | 'role' | 'due' | 'provenance'> & {
  standing: 'observed' | 'suggested';
  match?: string;
};

const RANK = { low: 0, medium: 1, high: 2, confirmed: 3 } as const;

/** The LMS's own date fields. Everything else is prose, which can say several dates. */
export const isStructured = (source: DeadlineSource): boolean =>
  source === 'assignment-page' || source === 'calendar';

export function sourceForPage(provenance: Provenance): DeadlineSource {
  if (provenance.strategy === 'lms-api' || provenance.pageType === 'calendar') return 'calendar';
  if (provenance.pageType === 'content-module' || provenance.pageType === 'content-topic') return 'content';
  if (provenance.pageType === 'announcements') return 'announcement';
  return 'assignment-page';
}

export function channelFor(source: DeadlineSource, sourceUrl: string): string {
  return source === 'content' || source === 'announcement' ? `${source}:${sourceUrl.slice(0, 500)}` : source;
}

const roleOf = (due: DueDate): DeadlineReading['role'] =>
  /^\s*(?:available|availability|ends|closes)\b/i.test(due.raw) && !/\bdue\b/i.test(due.raw) ? 'availability-end' : 'due';

/** The reading an extracted row's own date field amounts to, if it has a date. */
export function readingFromTask(task: CourseTask): NewReading | null {
  if (task.due.iso === null) return null;
  const source = sourceForPage(task.provenance);
  return {
    source,
    channel: channelFor(source, task.provenance.sourceUrl),
    role: roleOf(task.due),
    standing: 'observed',
    due: { ...task.due, lastObservedAt: task.due.lastObservedAt ?? task.updatedAt },
    provenance: task.provenance,
  };
}

const isCurrent = (reading: DeadlineReading) => reading.supersededAt === null;
const seenAt = (reading: { due: DueDate; provenance: Provenance }) =>
  reading.due.lastObservedAt ?? reading.provenance.capturedAt;

/**
 * A less certain parse cannot displace a certain one. The exception is a date
 * with its year written out: leaving off the clock time makes it less precise,
 * not less sure of the day.
 */
function isWeaker(incoming: DueDate, current: DueDate): boolean {
  if (RANK[incoming.confidence] >= Math.min(RANK[current.confidence], RANK.high)) return false;
  return !(incoming.confidence === 'medium' && /\b\d{4}\b/.test(incoming.raw));
}

function newId(ledger: readonly DeadlineReading[], reading: NewReading): string {
  const base = `${reading.channel}|${reading.role}|${reading.due.iso}`;
  let id = base;
  for (let n = 2; ledger.some((entry) => entry.id === id); n += 1) id = `${base}|${n}`;
  return id;
}

function append(ledger: readonly DeadlineReading[], next: NewReading, tentative = false): DeadlineReading {
  const at = seenAt(next);
  return {
    ...next,
    id: newId(ledger, next),
    ...(tentative ? { tentative: true } : {}),
    due: { ...next.due, lastObservedAt: at },
    firstObservedAt: at,
    lastObservedAt: at,
    supersededAt: null,
    supersededBy: null,
  };
}

/** The same date seen again. Keeps the more informative of the two wordings. */
function refresh(entry: DeadlineReading, next: NewReading): DeadlineReading {
  const at = seenAt(next);
  const newer = at >= entry.lastObservedAt;
  const losesDetail = next.due.timeAssumed && !entry.due.timeAssumed;
  const base = {
    ...entry,
    standing: entry.standing === 'suggested' && next.standing === 'observed' ? 'observed' as const : entry.standing,
    firstObservedAt: at < entry.firstObservedAt ? at : entry.firstObservedAt,
    lastObservedAt: newer ? at : entry.lastObservedAt,
  };
  if (!newer || losesDetail || RANK[next.due.confidence] < RANK[entry.due.confidence])
    return { ...base, due: { ...entry.due, lastObservedAt: base.lastObservedAt } };
  const { tentative: _settled, ...rest } = base;
  const stillTentative = entry.tentative === true && isWeaker(next.due, entry.due);
  return {
    ...rest,
    ...(stillTentative ? { tentative: true } : {}),
    due: { ...next.due, lastObservedAt: at },
    provenance: next.provenance,
    ...(next.match ? { match: next.match } : {}),
  };
}

function sameDate(a: DueDate, b: DueDate): boolean {
  if (!isDated(a) || !isDated(b)) return false;
  const zone = usableZone(a.timeZone ?? b.timeZone, 'UTC');
  return restates(a, b, zone);
}

/**
 * Whether merging two readings would give an observed day a time that was only
 * suggested, which may be about part of the work. They stay apart, whichever
 * was read first, so only the student can turn the suggestion into the deadline.
 */
function lendsTime(a: Pick<DeadlineReading, 'standing' | 'due'>, b: Pick<DeadlineReading, 'standing' | 'due'>): boolean {
  if (a.standing === b.standing) return false;
  const [suggested, observed] = a.standing === 'suggested' ? [a, b] : [b, a];
  return suppliesTime(observed.due, suggested.due);
}

/** Drops the oldest closed readings once the ledger is full, never live evidence. */
function capped(ledger: DeadlineReading[]): DeadlineReading[] {
  if (ledger.length <= MAX_DEADLINE_READINGS) return ledger;
  let excess = ledger.length - MAX_DEADLINE_READINGS;
  const drop = new Set<string>();
  const oldestFirst = [...ledger].sort((a, b) => a.lastObservedAt.localeCompare(b.lastObservedAt));
  const expendable = [
    (reading: DeadlineReading) => !isCurrent(reading) && reading.source !== 'student',
    (reading: DeadlineReading) => reading.standing !== 'observed',
    (reading: DeadlineReading) => !isStructured(reading.source) && reading.source !== 'student',
    () => true,
  ];
  for (const canDrop of expendable) {
    for (const reading of oldestFirst) {
      if (excess === 0) break;
      if (drop.has(reading.id) || !canDrop(reading)) continue;
      drop.add(reading.id);
      excess -= 1;
    }
  }
  return ledger.filter((reading) => !drop.has(reading.id));
}

/**
 * Adds everything one visit read. Readings from the same place are considered
 * together: a page that now states a new date and no longer states the old one
 * has changed its mind, while one that states both has not.
 */
export function recordReadings(
  ledger: readonly DeadlineReading[],
  incoming: readonly NewReading[],
): DeadlineReading[] {
  let next = [...ledger];
  const channels = new Map<string, NewReading[]>();
  for (const reading of incoming) {
    if (!isDated(reading.due)) continue;
    const key = `${reading.channel}\n${reading.role}`;
    channels.set(key, [...(channels.get(key) ?? []), reading]);
  }

  for (const batch of channels.values()) {
    const { channel, role, source } = batch[0]!;
    const inChannel = (entry: DeadlineReading) => entry.channel === channel && entry.role === role && isCurrent(entry);
    const matched = new Set<string>();
    const added: DeadlineReading[] = [];

    for (const reading of batch) {
      // A time given for a day already on record is a new statement: a decision
      // that weighed the day never weighed the time. One visit can say both.
      const known = next.find((entry) => inChannel(entry) && sameDate(entry.due, reading.due)
        && !lendsTime(entry, reading) && (added.includes(entry) || !suppliesTime(entry.due, reading.due)));
      if (known) {
        matched.add(known.id);
        next = next.map((entry) => (entry.id === known.id ? refresh(entry, reading) : entry));
        continue;
      }
      const settled = next.filter((entry) => inChannel(entry) && !entry.tentative && !added.includes(entry));
      // Two tabs can report out of order; an older sighting is not a change.
      if (settled.some((entry) => entry.lastObservedAt > seenAt(reading) && entry.standing === 'observed')) continue;
      const weaker = isStructured(source) && settled.some((entry) => isWeaker(reading.due, entry.due));
      const entry = append(next, reading, weaker);
      next.push(entry);
      added.push(entry);
    }

    for (const replacement of added) {
      next = next.map((entry) => {
        if (!inChannel(entry) || matched.has(entry.id) || added.some((other) => other.id === entry.id)) return entry;
        // A tentative or merely suggested date cannot close an observed one.
        if (replacement.tentative && !entry.tentative) return entry;
        if (replacement.standing === 'suggested' && entry.standing === 'observed') return entry;
        return { ...entry, supersededAt: replacement.firstObservedAt, supersededBy: replacement.id };
      });
    }
    // A settled reading of the same field answers an earlier uncertain one.
    if (isStructured(source)) {
      const settledId = [...matched, ...added.map((entry) => entry.id)]
        .find((id) => next.some((entry) => entry.id === id && !entry.tentative));
      const settled = next.find((entry) => entry.id === settledId);
      if (settled) {
        next = next.map((entry) => inChannel(entry) && entry.tentative && entry.id !== settled.id
          ? { ...entry, supersededAt: settled.lastObservedAt, supersededBy: settled.id }
          : entry);
      }
    }
  }
  return capped(next);
}

export interface Ledger {
  readings: DeadlineReading[];
  decision: DeadlineDecision | null;
}

/** The student's own date, as a reading like any other. */
export function studentReading(due: DueDate, provenance: Provenance, at: string): NewReading {
  return {
    source: 'student',
    channel: 'student',
    role: 'due',
    standing: 'observed',
    due: { ...due, confidence: 'confirmed', lastObservedAt: at },
    provenance,
  };
}

/** A change recorded before readings were kept: closed, and linked to what replaced it. */
function closedReading(entry: DeadlineReading, next: DeadlineReading | undefined, closedAt: string): DeadlineReading {
  const supersededAt = [entry.lastObservedAt, next?.firstObservedAt ?? closedAt].sort().at(-1)!;
  return { ...entry, supersededAt, supersededBy: next?.role === entry.role ? next.id : null };
}

/**
 * Rebuilds a ledger from a row written before readings were kept.
 *
 * Such a row held one Learn date at a time, whatever page it came from:
 * `dueHistory` is what that date used to be, so none of it is current. Only
 * the last date Learn showed is left open, beside the student's own.
 */
export function ledgerFromLegacy(task: CourseTask): Ledger {
  const observed = (iso: string | null, raw: string, at: string, provenance: Provenance, confidence: DueDate['confidence']): NewReading | null =>
    readingFromTask({
      ...task,
      provenance,
      due: { iso, raw, zoneEvidence: 'assumed-local', timeAssumed: false, confidence, lastObservedAt: at },
    });
  const corrections = task.corrections.filter((entry) => entry.field === 'due.iso');
  const setByStudent = corrections.length > 0 || task.due.confidence === 'confirmed';

  // The first correction replaced Learn's date; later ones replaced the student's.
  const [first] = corrections;
  const correctedAt = first?.correctedAt ?? task.updatedAt;
  const replaced = typeof first?.originalValue === 'string' && !Number.isNaN(Date.parse(first.originalValue))
    ? observed(
        first.originalValue, task.due.raw,
        task.due.lastObservedAt && task.due.lastObservedAt <= correctedAt ? task.due.lastObservedAt : correctedAt,
        task.provenance, 'high',
      )
    : null;
  const since = task.dueConflict?.observed;
  const latest = !setByStudent
    ? readingFromTask(task)
    : since
      ? observed(since.iso, since.raw, since.observedAt, since.provenance, since.confidence ?? 'high')
      : replaced;

  const past = task.dueHistory.flatMap((entry) => observed(entry.iso, entry.raw, entry.observedAt, entry.provenance, entry.confidence ?? 'high') ?? []);
  if (since && replaced && !past.some((entry) => entry.due.iso === replaced.due.iso)) past.push(replaced);
  if (past.at(-1)?.due.iso === latest?.due.iso) past.pop();

  let readings: DeadlineReading[] = [];
  for (const entry of latest ? [...past, latest] : past) readings.push(append(readings, entry));
  const open = latest ? readings.at(-1)! : null;
  // Seen again since, but it was noticed when the row says the date changed.
  if (open && !setByStudent && task.dueChangedAt && task.dueChangedAt < open.firstObservedAt)
    readings[readings.length - 1] = { ...open, firstObservedAt: task.dueChangedAt };
  readings = readings.map((entry, index) =>
    entry.id === open?.id ? entry : closedReading(entry, readings[index + 1], correctedAt));
  if (!setByStudent || task.due.iso === null) return { readings, decision: null };

  // A date Learn showed after the correction was never weighed by the student.
  const basis = readings.filter((entry) => !since || entry.id !== open?.id).map((entry) => entry.id);
  const decidedAt = corrections.at(-1)?.correctedAt ?? task.updatedAt;
  const own = append(readings, studentReading(task.due, task.provenance, decidedAt));
  return {
    readings: [...readings, own],
    decision: { kind: 'correction', readingId: own.id, decidedAt, basis: [...basis, own.id] },
  };
}

export function ledgerOf(task: CourseTask): Ledger {
  if (task.deadlineReadings) return { readings: task.deadlineReadings, decision: task.deadlineDecision ?? null };
  return ledgerFromLegacy(task);
}
