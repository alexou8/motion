import type { DateMention, PageType, Provenance } from '@/core/domain';
import { MAX_DATE_MENTIONS } from '@/core/domain';
import { datesIn } from '@/core/parse/dueDate';
import { isInsideEditor, readableFrames } from './frames';
import { EDITABLE_SELECTOR, composedClosest, elementLabelText, normalizedText, openShadowMatches } from './dom';

/**
 * Course text that states a date: an announcement, a syllabus table, a line in
 * an assignment's instructions.
 *
 * This only reports what is written and what it links to. Whether the date is
 * a deadline, and whose, is decided in src/core/deadlines without a DOM.
 * It reads the page already open in front of the student and nothing else.
 */

const BLOCK_SELECTOR = 'li, p, tr, dd, blockquote, div, h1, h2, h3, h4';
/** D2L's own date fields and list rows, which are read as fields, not prose. */
const FIELD_SELECTOR = '.d2l-dates-text, .d2l-folderdates-wrapper';
const HIDDEN_SELECTOR = '[hidden], [aria-hidden="true"], template, script, style, noscript';
/** What the student is writing is not something the course said, and nor is what is not shown. */
const NOT_COURSE_TEXT = `${HIDDEN_SELECTOR}, ${EDITABLE_SELECTOR}, textarea, select`;
const HEADING_SELECTOR = 'h1, h2, h3, h4, .d2l-heading, .d2l-htmlblock-title';
const ITEM_SELECTOR = 'article, section, li, .d2l-datalist-item, .d2l-widget';
const MAX_TEXT = 600;

const DUE_HEADER = /\b(?:due|deadline)\b/i;
/** Columns that describe an item without bearing on when it is due. */
const IGNORED_HEADER = /\b(?:weight|worth|value|marks?|points?|grade|percent|week)\b|%/i;

export interface DateMentionContext {
  document: Document;
  courseId: string;
  provenance: Provenance;
  ownTaskId?: string;
  /** Page chrome, supplied by the adapter that knows the platform. */
  navigationSelector: string;
  taskIdForHref(href: string): string | null;
  classifyUrl(url: string): PageType | null;
}

/** An element without the drafts and hidden parts inside it. */
function courseCopy(element: Element): Element {
  if (!element.querySelector(NOT_COURSE_TEXT)) return element;
  const copy = element.cloneNode(true) as Element;
  for (const part of Array.from(copy.querySelectorAll(NOT_COURSE_TEXT))) part.remove();
  return copy;
}

const courseText = (element: Element | null): string => normalizedText(element && courseCopy(element));

/** Header text for each column, or null when the table does not name them. */
function columnHeaders(row: Element): string[] | null {
  const first = row.closest('table')?.querySelector('tr');
  if (!first || first === row) return null;
  const cells = Array.from(first.children);
  return cells.length === row.children.length && cells.every((cell) => !cell.hasAttribute('colspan'))
    ? cells.map(courseText)
    : null;
}

/** A row reads as "Lab 3 | Due: Oct 14", using the table's own column names. */
function rowText(row: Element): string {
  const headers = columnHeaders(row);
  return Array.from(row.children)
    .flatMap((cell, index) => {
      const text = courseText(cell);
      const header = headers?.[index] ?? '';
      if (!text || (IGNORED_HEADER.test(header) && !DUE_HEADER.test(header))) return [];
      return [DUE_HEADER.test(header) ? `Due: ${text}` : text];
    })
    .join(' | ');
}

/** A block's text, one entry per line: a `<br>` separates lines without a space. */
function linesOf(block: Element): string[] {
  if (!block.querySelector('br')) return [courseText(block)];
  const copy = courseCopy(block).cloneNode(true) as Element;
  for (const br of Array.from(copy.querySelectorAll('br'))) br.replaceWith('\n');
  return (copy.textContent ?? '').split('\n').map((line) => line.replace(/\s+/g, ' ').trim());
}

/** The heading of the item a block belongs to, or the nearest one before it. */
function headingFor(block: Element): string | undefined {
  const own = block.closest(ITEM_SELECTOR)?.querySelector(HEADING_SELECTOR);
  let heading: Element | null | undefined = own && !own.contains(block) ? own : null;
  for (let sibling = block.previousElementSibling; !heading && sibling; sibling = sibling.previousElementSibling) {
    if (sibling.matches(HEADING_SELECTOR)) heading = sibling;
  }
  return courseText(heading ?? null).slice(0, 300) || undefined;
}

/** The page, and any document it shows inline, as Brightspace does for a syllabus file. */
function documentsOf({ document, classifyUrl }: DateMentionContext): Document[] {
  return [document, ...readableFrames(document, classifyUrl).filter((framed) => !isInsideEditor(framed))];
}

export function d2lDateMentions(context: DateMentionContext): DateMention[] {
  const mentions: DateMention[] = [];
  const seen = new Set<string>();
  for (const document of documentsOf(context)) {
    for (const block of openShadowMatches(document, BLOCK_SELECTOR)) {
      if (composedClosest(block, `${context.navigationSelector}, ${NOT_COURSE_TEXT}, ${FIELD_SELECTOR}`)) continue;
      const isRow = block.matches('tr');
      // A row is read whole; anything else only at its innermost block.
      if (!isRow && (block.closest('tr') || block.querySelector(BLOCK_SELECTOR))) continue;
      if (block.querySelector(FIELD_SELECTOR) || (isRow && block.querySelector('tr'))) continue;
      for (const text of isRow ? [rowText(block)] : linesOf(block)) {
        // Cutting a long line could cut a date in half, so it is left out.
        if (text.length > MAX_TEXT || seen.has(text) || datesIn(text).length === 0) continue;
        seen.add(text);
        const heading = headingFor(block);
        const links = Array.from(block.querySelectorAll('a[href]')).filter((anchor) => !anchor.closest(NOT_COURSE_TEXT)).flatMap((anchor) => {
          const taskId = context.taskIdForHref(anchor.getAttribute('href') ?? '');
          const label = elementLabelText(anchor, 300);
          return taskId && label ? [{ taskId, label }] : [];
        });
        mentions.push({
          text,
          courseId: context.courseId,
          ...(heading ? { heading } : {}),
          links: links.slice(0, 20),
          ...(context.ownTaskId ? { ownTaskId: context.ownTaskId } : {}),
          provenance: context.provenance,
        });
        if (mentions.length >= MAX_DATE_MENTIONS) return mentions;
      }
    }
  }
  return mentions;
}
