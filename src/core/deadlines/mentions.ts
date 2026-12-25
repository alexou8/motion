import type { CourseTask, DateMention, DueDate } from '../domain';
import { datesIn, parseDueDate } from '../parse/dueDate';
import { channelFor, sourceForPage, type NewReading } from './ledger';

/**
 * Finds due dates written in course text and matches them to tasks.
 *
 * Prose is easy to misread, and a wrong date applied silently is worse than
 * no date. So a sentence counts as evidence only when nothing about it is left
 * to interpretation: one date, a word that says it is a deadline, one task
 * named by its whole title or by a link to it, and no other words that could
 * change what is due. Everything short of that is offered to the student with
 * the reason, or ignored. No model is involved.
 */

export interface MentionReading {
  taskId: string;
  reading: NewReading;
}

const DUE_CUE =
  /\b(?:due(?: date)?|deadline|(?:submit(?:ted)?|hand(?:ed)? in|hand in|turn(?:ed)? in)\b[^.!?]{0,160}?\bby|(?:moved|extended|postponed|rescheduled|changed|pushed back) (?:to|until))\b/i;

/** Wording that turns a date into something other than the current deadline. */
const DOUBT = /\b(?:not|no longer|never|was|were|originally|previously|formerly|instead of|open(?:s|ed)?|start(?:s|ed)?|begin(?:s)?|available|if|unless|except|optional|tentative(?:ly)?|might|may be|could|late|penalt(?:y|ies)|earl(?:y|ier) than)\b/i;

/** Words that carry no meaning of their own next to a title and a date. */
const FILLER = new Set(
  ('a an and at by before for from in is it its of on or our please remember reminder that the this to until will your you all everyone hi hello note '
    + 'be been has have now new date time deadline due submit submitted hand handed turn turned must should assignment assessment task work item '
    + 'moved extended postponed rescheduled changed pushed back no later than midnight noon pm am a.m p.m est edt et eastern pst pdt cst cdt mst mdt utc gmt '
    + 'monday tuesday wednesday thursday friday saturday sunday mon tue tues wed thu thur thurs fri sat sun '
    + 'brightspace learn dropbox online via week').split(' '),
);
const COMMON = new Set('a an and the of for in on to your our part'.split(' '));

const words = (text: string): string[] =>
  text.toLowerCase().normalize('NFKC').replace(/[\u2018\u2019]/g, "'").match(/[\p{L}\p{N}]+(?:[.'][\p{L}\p{N}]+)*/gu) ?? [];

/** Where `needle` occurs in `haystack` as whole consecutive words, or -1. */
function indexOfWords(haystack: string[], needle: string[]): number {
  if (needle.length === 0) return -1;
  for (let at = 0; at + needle.length <= haystack.length; at += 1) {
    if (needle.every((word, offset) => haystack[at + offset] === word)) return at;
  }
  return -1;
}

const KINDS: Record<string, string> = {
  assignment: 'assignment', assignments: 'assignment', a: 'assignment', asg: 'assignment', asgn: 'assignment', hw: 'homework', homework: 'homework',
  lab: 'lab', quiz: 'quiz', project: 'project', essay: 'essay', paper: 'paper', report: 'report', reflection: 'reflection',
  exercise: 'exercise', tutorial: 'tutorial', discussion: 'discussion', milestone: 'milestone', module: 'module', test: 'test',
};

/** "Assignment 2", "A2" and "assignment #2" all name the same thing. */
function numbered(list: string[]): { name: string; wording: string }[] {
  return list.flatMap((word, at) => {
    const joined = word.match(/^([a-z]+)(\d{1,2})$/);
    if (joined && KINDS[joined[1]!]) return [{ name: `${KINDS[joined[1]!]} ${Number(joined[2])}`, wording: word.toUpperCase() }];
    const next = list[at + 1];
    if (word.length > 1 && KINDS[word] && next && /^\d{1,2}$/.test(next)) return [{ name: `${KINDS[word]} ${Number(next)}`, wording: `${word} ${next}` }];
    return [];
  });
}

/** Splits on sentence ends, leaving "Oct. 14" and "11:59 p.m. on" intact. */
export function sentences(text: string): string[] {
  return text.split(/(?<=[!?;])\s+|(?<=(?<!\b(?:[ap]\.m|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec|no|e\.g|i\.e))\.)\s+(?=\p{Lu})|\n+/iu)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

interface Match {
  task: CourseTask;
  reason: string;
  strong: boolean;
  /** The words that named the task, so what remains can be examined. */
  named: string[];
}

function matchTask(sentence: string[], mention: DateMention, tasks: readonly CourseTask[]): Match | null {
  const titles = new Map(tasks.map((task) => [task.id, words(task.title)]));
  // Only links in this sentence count; the next one may be about other work.
  const links = mention.links.filter((link) => indexOfWords(sentence, words(link.label)) >= 0);
  const linkedIds = new Set(links.map((link) => link.taskId));
  if (linkedIds.size > 1) return null;
  if (linkedIds.size === 1) {
    const task = tasks.find((entry) => linkedIds.has(entry.id));
    return task
      ? { task, strong: true, reason: 'Links to this item.', named: [...titles.get(task.id)!, ...links.flatMap((link) => words(link.label))] }
      : null;
  }

  let whole = tasks.filter((task) => indexOfWords(sentence, titles.get(task.id)!) >= 0);
  // "Lab report 2" also contains "Lab report"; only the longer one was meant.
  whole = whole.filter((task) => !whole.some((other) =>
    other !== task && titles.get(other.id)!.length > titles.get(task.id)!.length
    && indexOfWords(titles.get(other.id)!, titles.get(task.id)!) >= 0));
  if (whole.length > 1) return null;
  if (whole.length === 1) {
    const task = whole[0]!;
    const title = titles.get(task.id)!;
    // One ordinary word ("Essay") is not enough to be sure it names this item.
    const distinctive = title.filter((word) => !COMMON.has(word)).length >= 2;
    return {
      task, named: title, strong: distinctive,
      reason: distinctive ? `Names \u201c${task.title}\u201d.` : `Mentions \u201c${task.title}\u201d, which could mean something else.`,
    };
  }

  const names = numbered(sentence);
  const alias = tasks.flatMap((task) => {
    const own = new Set(numbered(titles.get(task.id)!).map((entry) => entry.name));
    const hit = names.find((entry) => own.has(entry.name));
    return hit ? [{ task, hit }] : [];
  });
  if (names.length === 1 && alias.length === 1) {
    const { task, hit } = alias[0]!;
    return { task, strong: false, reason: `Says \u201c${hit.wording}\u201d, which may mean this item.`, named: [...words(hit.wording), ...titles.get(task.id)!] };
  }
  if (names.length > 0) return null;

  const own = mention.ownTaskId ? tasks.find((task) => task.id === mention.ownTaskId) : undefined;
  if (own) return { task: own, strong: true, reason: 'Written on this item\u2019s own page.', named: titles.get(own.id)! };

  // "Now due Oct 21" under a heading that names the item. The heading may
  // cover more than one thing, so this is only ever offered.
  if (!mention.heading) return null;
  const under = matchTask(words(mention.heading), { ...mention, heading: undefined, links: [], ownTaskId: undefined }, tasks);
  return under && { ...under, strong: false, reason: `Written under \u201c${mention.heading.slice(0, 80)}\u201d.` };
}

/** Words left once the task, the date and ordinary connecting words are removed. */
function unexplained(sentence: string, dates: string[], named: string[]): string[] {
  let rest = sentence;
  for (const date of dates) rest = rest.replace(date, ' ');
  rest = rest.replace(/\b\d{1,2}(?::\d{2})?\s*(?:a\.?m\.?|p\.?m\.?)?(?=\W|$)/gi, ' ');
  const known = new Set(named);
  return words(rest).filter((word) => !FILLER.has(word) && !known.has(word));
}

/** The date after "to" or "now" in "moved from the 14th to the 21st". */
function newDateAfterMove(sentence: string, dates: string[]): string | null {
  if (dates.length !== 2 || !/\b(?:moved|extended|postponed|rescheduled|changed|pushed)\b/i.test(sentence)) return null;
  const second = sentence.lastIndexOf(dates[1]!);
  return /\b(?:to|until|now)\s+(?:\p{L}+,?\s+){0,2}$/iu.test(sentence.slice(0, second)) ? dates[1]! : null;
}

/** Every reading one page's text gives, grouped by task so each page is weighed once. */
export function matchMentions(mentions: readonly DateMention[], tasks: readonly CourseTask[], timeZone: string): Map<string, NewReading[]> {
  const byTask = new Map<string, NewReading[]>();
  for (const { taskId, reading } of mentions.flatMap((mention) => readMention(mention, tasks, timeZone)))
    byTask.set(taskId, [...(byTask.get(taskId) ?? []), reading]);
  return byTask;
}

export function readMention(mention: DateMention, tasks: readonly CourseTask[], timeZone: string): MentionReading[] {
  const source = sourceForPage(mention.provenance);
  // An assignment page's own instructions are prose, unlike its date field.
  const textSource = source === 'assignment-page' ? 'content' : source;
  const seenAt = mention.provenance.capturedAt;
  const eligible = tasks.filter((task) => task.courseId === mention.courseId && !task.archived);

  return sentences(mention.text).flatMap((sentence): MentionReading[] => {
    const dates = datesIn(sentence);
    if (dates.length === 0 || dates.length > 2 || !DUE_CUE.test(sentence)) return [];
    const changed = newDateAfterMove(sentence, dates);
    if (dates.length === 2 && !changed) return [];

    const match = matchTask(words(sentence), mention, eligible);
    if (!match) return [];

    // The clock and zone are read from the text around the date that counts.
    const wording = changed ? sentence.slice(sentence.lastIndexOf(changed)) : sentence;
    let due: DueDate;
    try {
      due = parseDueDate(wording, new Date(seenAt), timeZone);
    } catch {
      return [];
    }
    if (due.iso === null) return [];

    const leftover = unexplained(sentence, dates, match.named);
    const doubt = !match.strong
      ? null
      : changed ? 'It gives an old date and a new one.'
        : due.confidence === 'low' ? 'The day and month could be swapped.'
          : DOUBT.test(sentence) ? 'The wording may mean something other than the deadline.'
            : leftover.length > 0 ? `It also says \u201c${leftover.slice(0, 3).join(' ')}\u201d, so it may be about part of this.`
              : null;
    const strong = match.strong && doubt === null;
    return [{
      taskId: match.task.id,
      reading: {
        source: textSource,
        channel: channelFor(textSource, mention.provenance.sourceUrl),
        role: 'due',
        standing: strong ? 'observed' : 'suggested',
        match: [match.reason, doubt].filter(Boolean).join(' ').slice(0, 200),
        due: {
          ...due,
          // A student who accepts an ambiguous date is vouching for it.
          confidence: due.confidence === 'low' ? 'medium' : due.confidence,
          raw: sentence.slice(0, 300),
          lastObservedAt: seenAt,
        },
        provenance: mention.provenance,
      },
    }];
  });
}
