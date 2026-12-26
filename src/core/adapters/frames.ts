import type { PageType } from '../domain';
import { UNCHECKED_CONTENT, evaluateAssessmentContext, type AssessmentAssessment } from '../policy/assessment';
import { EDITABLE_SELECTOR, boundedVisibleText, composedClosest, openShadowMatches } from './dom';

/**
 * Documents a page shows inside itself.
 *
 * A page can be an ordinary reading and still embed an attempt, so checking the
 * outer page says nothing about its frames. Each is assessed on its own address,
 * title and text before anything in it is read.
 */

/**
 * Far above what a course page holds, embedded videos included, and low enough
 * to check on every read and action. A page past either limit has frames nobody
 * looked at, so it is restricted rather than presumed ordinary.
 */
const MAX_FRAMES = 200;
const MAX_DEPTH = 8;

type Classify = (url: string) => PageType | null;

/** The frame's document, or null when it belongs to another site. */
function documentIn(frame: Element): Document | null {
  try {
    return (frame as HTMLIFrameElement).contentDocument ?? null;
  } catch {
    return null;
  }
}

const isInline = (url: string) => url.startsWith('about:');

/** Where a frame is now, or where it was told to go when that cannot be read. */
function addressOf(frame: Element, inner: Document | null, base: string): string {
  if (inner?.URL && !isInline(inner.URL)) return inner.URL;
  // With `srcdoc` the browser ignores `src`, and neither says nowhere to go.
  const told = frame.hasAttribute('srcdoc') ? null : frame.getAttribute('src')?.trim();
  if (!told) return '';
  try {
    return new URL(told, base).href;
  } catch {
    return '';
  }
}

/** The address relative links in a document start from, as far as its own markup says. */
function baseOf(document: Document, address: string): string {
  const told = document.querySelector('base[href]')?.getAttribute('href');
  try {
    return told ? new URL(told, address).href : address;
  } catch {
    return address;
  }
}

/** What a frame shows. A sandboxed inline frame cannot be opened, but its markup is on the frame. */
function shownIn(frame: Element, inner: Document | null): Document | null {
  const markup = inner ? null : frame.getAttribute('srcdoc');
  return markup === null ? inner : new DOMParser().parseFromString(markup, 'text/html');
}

export function isEditable(document: Document): boolean {
  const body = document.body as HTMLElement | null;
  return document.designMode === 'on' || body?.isContentEditable === true || body?.closest(EDITABLE_SELECTOR) != null;
}

/** Whether a document is an editor, or is shown somewhere inside one. */
export function isInsideEditor(document: Document): boolean {
  const frame = document.defaultView?.frameElement ?? null;
  return isEditable(document)
    || (frame !== null && (composedClosest(frame, EDITABLE_SELECTOR) !== null || isInsideEditor(frame.ownerDocument)));
}

interface Framed {
  document: Document | null;
  /** Judged by its address, title and text. */
  assessment: AssessmentAssessment;
}

interface Traversal {
  frames: Framed[];
  /** False when a limit was reached with frames still unchecked. */
  complete: boolean;
}

function framesOf(document: Document, classify: Classify): Traversal {
  const found: Traversal = { frames: [], complete: true };
  // `address` is the last real one on the way in, which an inline document borrows for its links.
  const visit = (outer: Document, address: string, depth: number): void => {
    const base = baseOf(outer, address);
    const matches = openShadowMatches(outer, 'iframe, frame');
    let next = matches.next();
    for (; !next.done; next = matches.next()) {
      if (depth >= MAX_DEPTH || found.frames.length >= MAX_FRAMES) {
        found.complete = false;
        return;
      }
      const frame = next.value;
      const inner = documentIn(frame);
      const shown = shownIn(frame, inner);
      const url = addressOf(frame, inner, base);
      // Content that came with the page has no route to vouch for it as a
      // listing, whatever surrounds it, so its text always counts.
      const pageType = inner && isInline(inner.URL) ? 'unsupported' : classify(url) ?? 'unsupported';
      const assessment = evaluateAssessmentContext({
        pageType,
        url,
        ...(shown ? { pageTitle: shown.title, visibleText: boundedVisibleText(shown) } : {}),
      });
      found.frames.push({ document: inner, assessment });
      // Nothing inside a frame that must not be read is looked at either.
      // Markup is followed like a document: what it frames is still shown.
      if (shown && !assessment.restricted) visit(shown, inner && !isInline(inner.URL) ? inner.URL : base, depth + 1);
    }
    if (!next.value) found.complete = false;
  };
  visit(document, document.URL, 0);
  return found;
}

/** Same-origin documents shown in this page that may be read. */
export function readableFrames(document: Document, classify: Classify): Document[] {
  return framesOf(document, classify).frames.flatMap((frame) => (frame.document?.body && !frame.assessment.restricted ? [frame.document] : []));
}

/**
 * The assessment boundary for a page as the student sees it: its address, title
 * and text, and those of every frame it shows. Reading and acting both ask
 * here, so neither can go where the other would not. A page that embeds an
 * attempt is restricted as a whole, and so is one with more frames than were
 * checked.
 */
export function assessOpenPage(input: { document: Document; url: string; pageType: PageType; classify: Classify }): AssessmentAssessment {
  const { document, url, pageType, classify } = input;
  const own = evaluateAssessmentContext({ pageType, url, pageTitle: document.title, visibleText: boundedVisibleText(document) });
  if (own.restricted) return own;
  const { frames, complete } = framesOf(document, classify);
  return frames.find((frame) => frame.assessment.restricted)?.assessment ?? (complete ? own : UNCHECKED_CONTENT);
}
