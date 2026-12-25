/** Saving and editing checklists. Every change reads and writes in one transaction. */
import { samePage } from '@/core/adapters';
import { MAX_REQUIREMENTS, deriveRequirements, toRequirements } from '@/core/assist/requirements';
import { describeMerge, findChecklist, mergeRequirements } from '@/core/assist/mergeChecklist';
import { checklistSchema, type Checklist, type PageContent, type Requirement } from '@/core/domain';
import { openDatabase } from '@/core/storage/db';
import { STORE } from '@/core/storage/schema';

/** Applies one edit to the stored checklists. Returning null leaves them alone. */
async function editChecklists(edit: (all: Checklist[]) => Checklist | null): Promise<Checklist | null> {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(STORE.checklists, 'readwrite');
    const store = transaction.objectStore(STORE.checklists);
    let result: Checklist | null = null;
    const read = store.getAll();
    read.onsuccess = () => {
      try {
        const all = (read.result as unknown[]).flatMap((row) => {
          const parsed = checklistSchema.safeParse(row);
          return parsed.success ? [parsed.data] : [];
        });
        const next = edit(all);
        if (next) store.put((result = checklistSchema.parse(next)));
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    };
    transaction.oncomplete = () => resolve(result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export interface SavedChecklist {
  checklist: Checklist;
  requirements: number;
  summary: string;
}

/** Creates the checklist for a page, or brings the one already made from it up to date. */
export async function saveChecklist(
  content: PageContent,
  target: { courseId: string; taskId: string | null; title: string; now: string },
): Promise<SavedChecklist | null> {
  const derived = deriveRequirements(content.instructionBlocks);
  if (derived.length === 0) return null;
  const { now } = target;
  const fresh = toRequirements(
    derived,
    { url: content.url, pageTitle: content.title, pageType: content.pageType, capturedAt: content.capturedAt },
    () => crypto.randomUUID(),
  );
  let summary = `Created a checklist with ${fresh.length} requirements.`;
  const checklist = await editChecklists((all) => {
    const existing = findChecklist(all, { url: content.url, taskId: target.taskId, samePage });
    if (!existing)
      return {
        id: crypto.randomUUID(),
        courseId: target.courseId,
        taskId: target.taskId,
        title: target.title,
        items: fresh,
        createdAt: now,
        updatedAt: now,
      };
    const { items, ...counts } = mergeRequirements(existing.items, fresh, {
      noticedAt: now,
      complete: fresh.length < MAX_REQUIREMENTS,
    });
    summary = describeMerge(counts);
    return { ...existing, taskId: existing.taskId ?? target.taskId, items, updatedAt: now };
  });
  return checklist && { checklist, requirements: fresh.length, summary };
}

function editItems(
  checklistId: string,
  edit: (items: Requirement[], checklist: Checklist) => Requirement[] | null,
): Promise<Checklist | null> {
  return editChecklists((all) => {
    const checklist = all.find(({ id }) => id === checklistId);
    const items = checklist && edit(checklist.items, checklist);
    return checklist && items ? { ...checklist, items, updatedAt: new Date().toISOString() } : null;
  });
}

export function toggleRequirement(checklistId: string, requirementId: string, done: boolean) {
  return editItems(checklistId, (items) =>
    items.map((item) => (item.id === requirementId ? { ...item, done } : item)),
  );
}

/** What the panel was showing for one item when the student answered. */
export interface SeenRequirement {
  text: string;
  noticedAt: string | null;
}

/**
 * Settles a flagged change. Only an item the page dropped, or the student's
 * own, can be removed. An item keeps its id when it is reworded, so the answer
 * must also match the wording and the change it was given for.
 */
export function reviewRequirement(
  checklistId: string,
  requirementId: string,
  decision: 'keep' | 'remove',
  seen: SeenRequirement,
) {
  return editItems(checklistId, (items) => {
    const target = items.find(({ id }) => id === requirementId);
    if (!target || target.text !== seen.text || (target.change?.noticedAt ?? null) !== seen.noticedAt) return null;
    if (decision === 'remove')
      return target.manual || target.change?.kind === 'missing' ? items.filter((item) => item !== target) : null;
    if (!target.change) return null;
    const { change } = target;
    return items.map((item) => (item === target ? { ...item, change: { ...change, reviewed: true } } : item));
  });
}

/** Adds something the student wrote themselves. A new reading of the page never touches it. */
export function addRequirement(checklistId: string, text: string) {
  return editItems(checklistId, (items) => {
    const source = items[0]?.provenance;
    if (!source) return null;
    const provenance = { ...source, capturedAt: new Date().toISOString(), strategy: 'student' };
    return [...items, { id: crypto.randomUUID(), text, done: false, manual: true, provenance }];
  });
}
