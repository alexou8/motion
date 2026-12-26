/**
 * Whether the student can see something, by asking the page rather than its markup.
 *
 * Two questions. `isVisible` is whether a control may be offered at all, which
 * includes ones only a screen reader finds. `isOnShow` and `shownText` are
 * stricter: whether a value may be copied into a question. There the answer is
 * no whenever the page leaves it in doubt.
 *
 * Works in any same-origin document, so nothing here compares constructors: an
 * element in a frame is not an instance of this window's classes.
 */
import { composedParent } from '@/core/adapters';

/** jsdom has no layout, so there only the structural checks apply. */
const hasLayout = (document: Document) => document.documentElement.getClientRects().length > 0;

const styleOf = (element: Element) => element.ownerDocument.defaultView?.getComputedStyle(element) ?? null;

const isSet = (value: string, unset = 'none') => value !== '' && value !== unset;

/** Whether an element or anything around it is switched off or not displayed. */
function isConcealed(element: Element): boolean {
  let ancestor: Element | null = element;
  while (ancestor) {
    const parent = ancestor.parentElement;
    if (parent?.shadowRoot && !ancestor.assignedSlot) return true;
    if (parent?.localName === 'slot' && (parent as HTMLSlotElement).assignedNodes().length > 0) return true;
    // Drawings have no such attributes.
    if ('hidden' in ancestor && (ancestor.hasAttribute('hidden') || ancestor.hasAttribute('inert'))) return true;
    const style = styleOf(ancestor);
    if (!style || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return true;
    if (style.opacity !== '' && Number(style.opacity) === 0) return true;
    ancestor = composedParent(ancestor);
  }
  return false;
}

export function isVisible(element: Element): boolean {
  // In a browser, projected controls without a rendered box must never receive a handle.
  return !isConcealed(element) && (!hasLayout(element.ownerDocument) || element.getClientRects().length > 0);
}

/** Smaller than this in either direction, nothing can be read. */
const SMALLEST = 5;
const FAINTEST = 0.1;

const isTransparent = (color: string) => /^rgba\(.*,\s*0(?:\.0\d*)?\)$|\/\s*0(?:\.0\d*)?%?\s*\)$/.test(color);

/** Whether text an element draws in its own style can be read. */
function drawsText(element: Element): boolean {
  let boxed: Element | null = element;
  while (boxed && styleOf(boxed)?.display === 'contents') boxed = composedParent(boxed);
  const style = styleOf(element);
  if (!style || !boxed?.checkVisibility()) return false;
  let opacity = 1;
  for (let around: Element | null = element; around; around = composedParent(around)) opacity *= Number(styleOf(around)?.opacity || 1);
  return opacity >= FAINTEST
    && parseFloat(style.fontSize) >= SMALLEST
    && !isTransparent(style.webkitTextFillColor || style.color)
    && !isSet(style.getPropertyValue('-webkit-text-security'));
}

type Range1D = [from: number, to: number];
interface Box { x: Range1D; y: Range1D }

const boxOf = ({ left, right, top, bottom }: DOMRect): Box => ({ x: [left, right], y: [top, bottom] });
const length = ([from, to]: Range1D) => to - from;
/** What is left of one axis, or null when less than half of it is. */
function cut(axis: Range1D, to: Range1D): Range1D | null {
  const left: Range1D = [Math.max(axis[0], to[0]), Math.min(axis[1], to[1])];
  return length(left) > 0 && length(left) >= length(axis) / 2 ? left : null;
}

/** Where a scroller's content lies on one axis, on or off its screen. */
const extent = ([from, to]: Range1D, scrolled: number, size: number, fromEnd = false): Range1D =>
  fromEnd ? [to - scrolled - size, to - scrolled] : [from - scrolled, from - scrolled + size];

/** Something that cuts a shape out of what it holds, or blurs it, may leave nothing to read. */
const isCutOut = (style: CSSStyleDeclaration) => isSet(style.clipPath) || isSet(style.getPropertyValue('mask-image'))
  || (isSet(style.getPropertyValue('clip'), 'auto') && ['absolute', 'fixed'].includes(style.position))
  || /opacity|blur|brightness|url/.test(style.filter);

/** Whether a fixed or absolute box inside an element is placed against it. */
function anchors(style: CSSStyleDeclaration, position: string): boolean {
  if (position === 'absolute' && style.position !== 'static') return true;
  return ['transform', 'translate', 'rotate', 'scale', 'perspective', 'filter', 'backdrop-filter'].some((name) => isSet(style.getPropertyValue(name)))
    || /paint|layout|strict|content/.test(style.contain)
    || /transform|perspective|filter/.test(style.willChange);
}

/** What a page shows of itself on each axis: all it can scroll to, or only the window. */
function pageBox(document: Document, isFixed: boolean): Box | null {
  const view = document.defaultView;
  if (!view) return null;
  const root = document.documentElement;
  const own = view.getComputedStyle(root);
  // The body's own overflow belongs to the page when the root sets none.
  const { overflowX, overflowY } = own.overflowX === 'visible' && own.overflowY === 'visible' && document.body ? view.getComputedStyle(document.body) : own;
  const still = (overflow: string) => isFixed || overflow === 'hidden' || overflow === 'clip'
    || view.frameElement?.getAttribute('scrolling')?.toLowerCase() === 'no';
  const { scrollWidth = 0, scrollHeight = 0 } = document.scrollingElement ?? root;
  return {
    x: still(overflowX) ? [0, view.innerWidth] : extent([0, root.clientWidth], view.scrollX, Math.max(scrollWidth, view.innerWidth), own.direction === 'rtl'),
    y: still(overflowY) ? [0, view.innerHeight] : extent([0, view.innerHeight], view.scrollY, Math.max(scrollHeight, view.innerHeight)),
  };
}

/**
 * Whether at least half of a box is on screen or can be scrolled to, following
 * it outwards through everything that can cut it off.
 */
function canBeReached(box: Box, position: string, container: Element | null, document: Document): boolean {
  let { x, y } = box;
  let placed = position;
  const root = document.documentElement;
  const rootStyle = styleOf(root);
  const cutTo = (axis: Range1D, sides: Range1D, overflow: string, scrolled: number, size: number, fromEnd?: boolean): Range1D | null => {
    if (overflow === 'visible') return axis;
    if (overflow === 'hidden' || overflow === 'clip') return cut(axis, sides);
    // Scrolled to, it is somewhere inside the scroller.
    return cut(axis, extent(sides, scrolled, size, fromEnd)) && sides;
  };
  for (let around = container; around; around = composedParent(around)) {
    const style = styleOf(around);
    if (!style || isCutOut(style)) return false;
    if (around === root) break;
    if ((placed === 'fixed' || placed === 'absolute') && !anchors(style, placed)) continue;
    placed = style.position;
    // Paint containment cuts off what sticks out even where the overflow is visible.
    const cuts = /paint|strict|content/.test(style.contain) || isSet(style.getPropertyValue('content-visibility'), 'visible');
    const overflowOf = (overflow: string) => (cuts && overflow === 'visible' ? 'clip' : overflow);
    const isPage = !cuts && around === document.body && rootStyle?.overflowX === 'visible' && rootStyle.overflowY === 'visible';
    // Neither has a box of its own to cut with.
    if (isPage || style.display === 'contents' || style.display === 'inline') continue;
    const sides = boxOf(around.getBoundingClientRect());
    const left = cutTo(x, sides.x, overflowOf(style.overflowX), around.scrollLeft, around.scrollWidth, style.direction === 'rtl');
    const top = cutTo(y, sides.y, overflowOf(style.overflowY), around.scrollTop, around.scrollHeight);
    if (!left || !top) return false;
    [x, y] = [left, top];
  }
  const page = pageBox(document, placed === 'fixed');
  return page !== null && cut(x, page.x) !== null && cut(y, page.y) !== null;
}

/**
 * Whether the student can read what a field holds. A field shrunk to a point,
 * pushed out of reach or inside closed details is still there to a screen
 * reader, but its value is not on show. Colours that match their background and
 * things drawn on top are not looked for; the threat model says so.
 */
export function isOnShow(element: Element): boolean {
  if (!isVisible(element)) return false;
  if (!hasLayout(element.ownerDocument)) return true;
  const style = styleOf(element)!;
  const box = boxOf(element.getBoundingClientRect());
  return drawsText(element) && !isCutOut(style)
    && length(box.x) >= SMALLEST && length(box.y) >= SMALLEST
    && Math.abs(parseFloat(style.textIndent)) < length(box.x)
    && canBeReached(box, style.position, composedParent(element), element.ownerDocument);
}

/** Whether every line of a piece of text is drawn where it can be read. */
function isTextOnShow(text: Text, holder: Element): boolean {
  // Closed details keep a layout for the text they hold directly, and no other sign of being shut.
  if (isConcealed(holder) || holder.matches('details:not([open])')) return false;
  const document = holder.ownerDocument;
  if (!hasLayout(document)) return true;
  if (!drawsText(holder)) return false;
  const range = document.createRange();
  range.selectNodeContents(text);
  const drawn = Array.from(range.getClientRects(), boxOf).filter(({ x }) => length(x) > 0);
  return drawn.length > 0 && drawn.every((line) => length(line.y) >= SMALLEST && canBeReached(line, 'static', holder, document));
}

const MAX_NODES = 20_000;

/**
 * The text an editor visibly holds, and whether it holds anything else. The
 * caller has already found the editor itself on show.
 */
export function shownText(editor: Element, limit = 20_000): { text: string; more: boolean } {
  // A null is a break between words, where a block ends.
  const pending: [node: Node | null, holder: Element][] = [[editor, editor]];
  let text = '';
  let more = false;
  for (let visited = 0; pending.length; visited += 1) {
    if (visited > MAX_NODES || text.length > limit) return { text: text.slice(0, limit), more: true };
    const [node, holder] = pending.pop()!;
    if (!node) text += ' ';
    else if (node.nodeType === Node.TEXT_NODE) {
      const said = node.textContent ?? '';
      if (!said.trim() || isTextOnShow(node as Text, holder)) text += said;
      else more = true;
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const element = node as Element;
      // What a field, a frame or a script holds is not the editor's text.
      if (element.matches('input, textarea, select, iframe, object, script, style, noscript, template')) {
        more = true;
        continue;
      }
      const isInline = element.localName !== 'br' && styleOf(element)?.display === 'inline';
      if (!isInline) pending.push([null, holder]);
      const assigned = element.localName === 'slot' ? (element as HTMLSlotElement).assignedNodes() : [];
      const children = assigned.length ? assigned : (element.shadowRoot ?? element).childNodes;
      for (let index = children.length - 1; index >= 0; index -= 1) pending.push([children[index]!, element]);
      if (!isInline) text += ' ';
    }
  }
  return { text, more };
}
