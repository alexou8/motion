import { identifierOf, pathIdentifiers, repeatsPath } from './d2lIdentifiers';

/** DOM utilities are intentionally read-only; adapters run against the live LMS page. */

/**
 * Yields matches in document order, through native open roots only. Returns
 * false when it stopped before the end of the page.
 */
export function* openShadowMatches(root: ParentNode, selector: string): Generator<Element, boolean> {
  const pending: Element[] = [];
  let element = root.firstElementChild;
  let visited = 0;
  while (element && visited < 50_000) {
    visited += 1;
    if (element.matches(selector)) yield element;
    if (element.nextElementSibling) pending.push(element.nextElementSibling);
    const shadowChild = element.shadowRoot?.firstElementChild;
    const lightChild = element.firstElementChild;
    if (shadowChild && lightChild) pending.push(lightChild);
    element = shadowChild ?? lightChild ?? pending.pop() ?? null;
  }
  return element === null;
}

export function composedParent(element: Element): Element | null {
  if (element.assignedSlot) return element.assignedSlot;
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

/** What the student writes in, as opposed to what the page says. */
export const EDITABLE_SELECTOR = '[contenteditable="" i], [contenteditable="true" i], [contenteditable="plaintext-only" i]';

const STUDENT_TEXT_SELECTOR = `textarea, ${EDITABLE_SELECTOR}`;

/** The nearest match at or above an element, looking out of shadow roots too. */
export function composedClosest(element: Element, selector: string): Element | null {
  let current: Element | null = element;
  while (current && !current.matches(selector)) current = composedParent(current);
  return current;
}

/**
 * Whether an element is, or is part of, something the student writes in.
 *
 * Every reader below leaves such text out, so what a page says never includes
 * what the student is writing on it. Titles, labels, headings, tasks and dates
 * all come from here, and any of them can end up in a request to a model. The
 * one exception is `boundedVisibleText`, which only decides whether Motion must
 * stand back and is never stored or sent.
 */
export function isStudentText(element: Element): boolean {
  return element.ownerDocument.designMode === 'on' || composedClosest(element, STUDENT_TEXT_SELECTOR) !== null;
}

/** Link text can be projected through slots instead of stored on the anchor. */
export function elementLabelText(element: Element, limit = 500): string {
  return isStudentText(element) ? '' : composedText(element, limit, { visibleOnly: false, except: STUDENT_TEXT_SELECTOR });
}

/** Everything the page shows, drafts included. Only for assessment checks, which must see it all. */
export function boundedVisibleText(document: Document, limit = 4_000): string {
  return document.body ? composedText(document.body, limit, { visibleOnly: true }) : '';
}

function composedText(element: Element, limit: number, { visibleOnly, except = '' }: { visibleOnly: boolean; except?: string }): string {
  const pending: Node[] = [element];
  const maxVisited = 50_000;
  let text = '';
  let visited = 0;
  while (pending.length && text.length < limit && visited < maxVisited) {
    const node = pending.pop()!;
    visited += 1;
    if (node.nodeType === Node.TEXT_NODE) {
      if (visibleOnly) {
        const root = node.getRootNode();
        const textParent = (node as Text).assignedSlot ?? node.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
        const style = textParent ? element.ownerDocument.defaultView?.getComputedStyle(textParent) : undefined;
        if (style?.visibility === 'hidden' || style?.visibility === 'collapse') continue;
      }
      text += ` ${node.textContent ?? ''}`.slice(0, limit - text.length);
      continue;
    }
    if (node instanceof Element) {
      if (node.matches('script, style, noscript, template')) continue;
      if (except && node.matches(except)) continue;
      if (visibleOnly) {
        if (node.matches('[hidden]')) continue;
        const style = element.ownerDocument.defaultView?.getComputedStyle(node);
        // Descendants can override inherited visibility, unlike display:none.
        if (style?.display === 'none') continue;
      }
    }
    const assigned = node instanceof HTMLSlotElement ? node.assignedNodes() : [];
    const parent = node instanceof Element && node.shadowRoot ? node.shadowRoot : node;
    const children = assigned.length ? assigned : parent.childNodes;
    const remaining = maxVisited - visited - pending.length;
    for (let index = Math.min(children.length, remaining) - 1; index >= 0; index -= 1) pending.push(children[index]!);
  }
  return text.replace(/\s+/g, ' ').trim();
}

/** The first element of the course's own that matches, in order of preference. */
export function firstMatch(root: ParentNode, selectors: readonly string[]): Element | null {
  for (const selector of selectors) {
    for (const match of root.querySelectorAll(selector)) if (!isStudentText(match)) return match;
  }
  return null;
}

export function allMatches(root: ParentNode, selectors: readonly string[]): Element[] {
  const seen = new Set<Element>();
  const matches: Element[] = [];
  for (const selector of selectors) {
    for (const element of root.querySelectorAll(selector)) {
      if (!seen.has(element)) {
        seen.add(element);
        matches.push(element);
      }
    }
  }
  return matches;
}

/** An element's text, without anything the student wrote in or around it. */
export function normalizedText(element: Element | null): string {
  if (!element || isStudentText(element)) return '';
  let said = element;
  if (element.querySelector(STUDENT_TEXT_SELECTOR)) {
    said = element.cloneNode(true) as Element;
    for (const own of said.querySelectorAll(STUDENT_TEXT_SELECTOR)) own.remove();
  }
  return said.textContent?.replace(/\s+/g, ' ').trim() ?? '';
}

export function attributeText(element: Element, names: readonly string[]): string {
  for (const name of names) {
    const value = element.getAttribute(name)?.trim();
    if (value) return value;
  }
  return '';
}

/**
 * The URL Motion stores as a source. Brightspace serves every assignment from
 * one path and tells them apart by numeric ids in the query, so dropping the
 * whole query would leave a link that opens nothing. An id the path already
 * states adds nothing and is dropped too, as is everything else in the query:
 * session, tracking and view state.
 */
export function canonicalUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const identity = [...parsed.searchParams].filter(([key, value]) => {
      const name = identifierOf(key);
      return name !== null && /^\d+$/.test(value) && !repeatsPath(parsed, name, value);
    });
    parsed.search = new URLSearchParams(identity).toString();
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return url;
  }
}

export function absoluteUrl(href: string, baseUrl: string): string | null {
  try {
    return new URL(href, baseUrl).toString();
  } catch {
    return null;
  }
}

/**
 * The longest warning the page-observed and extraction-result contracts accept
 * (`src/core/messaging/contracts.ts`). One over-long warning makes the worker
 * reject the whole message, so warnings are bounded where they are produced.
 */
export const MAX_WARNING_LENGTH = 500;

export function boundedWarning(text: string): string {
  return text.length > MAX_WARNING_LENGTH ? `${text.slice(0, MAX_WARNING_LENGTH - 1)}…` : text;
}

export function courseIdFromUrl(url: string): string | null {
  try {
    return pathIdentifiers(new URL(url).pathname).get('ou') ?? null;
  } catch {
    return null;
  }
}

export function extractWeight(text: string): number | null {
  const match = text.match(/(\d{1,3}(?:\.\d+)?)\s*%/);
  if (!match?.[1]) return null;
  const weight = Number(match[1]);
  return weight >= 0 && weight <= 100 ? weight : null;
}

/** What the page says. Never what the student is writing on it: this text can go to a cloud model. */
export function readablePageText(document: Document): { text: string; warnings: string[] } {
  const warnings: string[] = [];
  const region = firstMatch(document, ['main', '[role="main"]', '.d2l-page-main', '#d2l-main-wrapper']);
  const source = region ?? document.body;
  if (!region) warnings.push('Main content region was not found; captured the document body.');
  if (!source) return { text: '', warnings: [...warnings, 'Document body is not available.'] };

  // Clone before removing navigation and scripts: the content script must not
  // alter a D2L skin, because skins often share nodes with its own controls.
  const copy = source.cloneNode(true) as Element;
  for (const element of copy.querySelectorAll(`script, style, noscript, nav, header, footer, [aria-hidden="true"], ${STUDENT_TEXT_SELECTOR}`)) element.remove();
  // `source` can be the body, which `firstMatch` did not choose.
  const text = (isStudentText(source) ? '' : normalizedText(copy).slice(0, 20_000))
    // Text a component draws is not in the clone.
    || (isStudentText(document.body) ? '' : composedText(document.body, 20_000, { visibleOnly: true, except: STUDENT_TEXT_SELECTOR }));
  if (!text) warnings.push('Readable content was empty or the page is still loading.');
  return { text, warnings };
}
