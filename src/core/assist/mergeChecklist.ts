import type { Checklist, Requirement } from '../domain';

/**
 * Brings a stored checklist up to date with a new reading of its page.
 *
 * Nothing the student did is lost: ticks and their own items always survive,
 * and an item whose instructions changed is flagged rather than replaced or
 * removed. Matching is by wording alone, so when two items could each be the
 * reworded one, Motion pairs neither and shows both.
 */

/** Share of words two sentences must have in common to be one item reworded. */
const REWORDED_AT_LEAST = 0.6;

const fold = (text: string) => text.toLowerCase().replace(/\s+/g, ' ').trim();
const words = (text: string) => new Set(fold(text).match(/[\p{L}\p{N}]+/gu) ?? []);

function likeness(a: string, b: string): number {
  const left = words(a);
  const right = words(b);
  if (left.size + right.size === 0) return 0;
  return (2 * [...left].filter((word) => right.has(word)).length) / (left.size + right.size);
}

/** Pairs each old item with the one new item it most resembles, if that is mutual and clear. */
function pairReworded(old: Requirement[], fresh: Requirement[]): Map<Requirement, Requirement> {
  const best = (item: Requirement, others: Requirement[]) => {
    const ranked = others
      .map((other) => ({ other, score: likeness(item.text, other.text) }))
      .sort((a, b) => b.score - a.score);
    const [first, second] = ranked;
    return first && first.score >= REWORDED_AT_LEAST && first.score !== second?.score ? first.other : null;
  };
  const pairs = new Map<Requirement, Requirement>();
  for (const item of old) {
    const match = best(item, fresh);
    if (match && best(match, old) === item) pairs.set(item, match);
  }
  return pairs;
}

export interface MergedRequirements {
  items: Requirement[];
  added: number;
  reworded: number;
  missing: number;
}

export function mergeRequirements(
  existing: readonly Requirement[],
  fresh: readonly Requirement[],
  /** `complete` is false when the reading stopped at its limit, so absence proves nothing. */
  { noticedAt, complete }: { noticedAt: string; complete: boolean },
): MergedRequirements {
  const byText = new Map(fresh.map((item) => [fold(item.text), item]));
  const unmatched: Requirement[] = [];
  const same = new Map<Requirement, Requirement>();
  for (const item of existing) {
    if (item.manual) continue;
    const match = byText.get(fold(item.text));
    if (match) {
      same.set(item, match);
      byText.delete(fold(item.text));
    } else unmatched.push(item);
  }
  const pairs = pairReworded(unmatched, [...byText.values()]);
  const counts = { added: 0, reworded: 0, missing: 0 };

  const kept = existing.map((item): Requirement => {
    if (item.manual) return item;
    const unchanged = same.get(item);
    if (unchanged)
      return {
        ...item,
        provenance: unchanged.provenance,
        change: item.change?.kind === 'missing' ? null : item.change,
      };

    const reworded = pairs.get(item);
    if (reworded) {
      byText.delete(fold(reworded.text));
      // Compare with the wording the student last accepted, not a version they never reviewed.
      const pending = item.change?.kind === 'reworded' && !item.change.reviewed ? item.change.previousText : null;
      const previousText = pending ?? item.text;
      const next = { ...item, text: reworded.text, provenance: reworded.provenance };
      if (fold(previousText) === fold(reworded.text)) return { ...next, change: null };
      counts.reworded += 1;
      return { ...next, change: { kind: 'reworded', previousText, noticedAt, reviewed: false } };
    }

    if (!complete || item.change?.kind === 'missing') return item;
    counts.missing += 1;
    return { ...item, change: { kind: 'missing', previousText: null, noticedAt, reviewed: false } };
  });

  const added = [...byText.values()].map((item): Requirement => ({
    ...item,
    change: { kind: 'new', previousText: null, noticedAt, reviewed: false },
  }));
  counts.added = added.length;
  return { items: [...kept, ...added], ...counts };
}

/** The checklist already made from this page for this task, newest first. */
export function findChecklist(
  checklists: readonly Checklist[],
  target: { url: string; taskId: string | null; samePage: (a: string, b: string) => boolean },
): Checklist | null {
  return (
    checklists
      .filter(
        ({ taskId, items }) =>
          (taskId === null || target.taskId === null || taskId === target.taskId) &&
          items.some(({ provenance: { sourceUrl } }) => sourceUrl === target.url || target.samePage(sourceUrl, target.url)),
      )
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0] ?? null
  );
}

export function describeMerge({ added, reworded, missing }: Omit<MergedRequirements, 'items'>): string {
  const parts = [
    added > 0 && `${added} new`,
    reworded > 0 && `${reworded} reworded`,
    missing > 0 && `${missing} no longer found on the page`,
  ].filter(Boolean);
  return parts.length === 0
    ? 'Read the page again. The checklist is unchanged.'
    : `Updated the checklist: ${parts.join(', ')}. Your ticks and your own items were kept.`;
}
