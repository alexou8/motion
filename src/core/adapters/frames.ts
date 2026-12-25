import type { PageType } from '../domain';
import { evaluateAssessmentContext, type AssessmentAssessment } from '../policy/assessment';
import { EDITABLE_SELECTOR, boundedVisibleText, composedClosest, openShadowMatches } from './dom';

/**
 * Documents a page shows inside itself.
 *
 * A page can be an ordinary reading and still embed an attempt, so checking the
 * outer page says nothing about its frames. Each is assessed on its own address,
 * title and text before anything in it is read.
 */

const MAX_FRAMES = 20;
const MAX_DEPTH = 3;

type Classify = (url: string) => PageType | null;

/** The frame's document, or null when it belongs to another site. */
function documentIn(frame: Element): Document | null {
  try {
    return (frame as HTMLIFrameElement).contentDocument ?? null;
  } catch {
    return null;
  }
}

/** Where a frame is now, or where it was told to go when that cannot be read. */
function addressOf(frame: Element, inner: Document | null, base: string): string {
  if (inner?.URL && !inner.URL.startsWith('about:')) return inner.URL;
  try {
    return new URL(frame.getAttribute('src') ?? '', base).href;
  } catch {
    return '';
  }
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

function framesOf(document: Document, classify: Classify, depth = 0): Framed[] {
  if (depth >= MAX_DEPTH) return [];
  const found: Framed[] = [];
  for (const frame of openShadowMatches(document, 'iframe, frame')) {
    if (found.length >= MAX_FRAMES) break;
    const inner = documentIn(frame);
    const url = addressOf(frame, inner, document.URL);
    const pageType = classify(url) ?? 'unsupported';
    const assessment = evaluateAssessmentContext({
      pageType,
      url,
      ...(inner ? { pageTitle: inner.title, visibleText: boundedVisibleText(inner) } : {}),
    });
    found.push({ document: inner, assessment });
    // Nothing inside a frame that must not be read is looked at either.
    if (inner && !assessment.restricted) found.push(...framesOf(inner, classify, depth + 1));
  }
  return found.slice(0, MAX_FRAMES);
}

/** Same-origin documents shown in this page that may be read. */
export function readableFrames(document: Document, classify: Classify): Document[] {
  return framesOf(document, classify).flatMap((frame) => (frame.document?.body && !frame.assessment.restricted ? [frame.document] : []));
}

/**
 * The assessment boundary for a page as the student sees it: its address, title
 * and text, and those of every frame it shows. Reading and acting both ask
 * here, so neither can go where the other would not. A page that embeds an
 * attempt is restricted as a whole.
 */
export function assessOpenPage(input: { document: Document; url: string; pageType: PageType; classify: Classify }): AssessmentAssessment {
  const { document, url, pageType, classify } = input;
  const own = evaluateAssessmentContext({ pageType, url, pageTitle: document.title, visibleText: boundedVisibleText(document) });
  if (own.restricted) return own;
  return framesOf(document, classify).find((frame) => frame.assessment.restricted)?.assessment ?? own;
}
