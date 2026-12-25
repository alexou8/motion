/** Whether the student can see an element, by asking the page rather than its markup. */
import { composedParent } from '@/core/adapters';

/** jsdom has no layout, so there only the structural checks apply. */
const hasLayout = () => document.documentElement.getClientRects().length > 0;

export function isVisible(element: Element): boolean {
  let ancestor: Element | null = element;
  while (ancestor) {
    const parent = ancestor.parentElement;
    if (parent?.shadowRoot && !ancestor.assignedSlot) return false;
    if (parent instanceof HTMLSlotElement && parent.assignedNodes().length > 0) return false;
    if (ancestor instanceof HTMLElement) {
      if (ancestor.hidden || ancestor.hasAttribute('inert')) return false;
      const style = window.getComputedStyle(ancestor);
      if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse') return false;
      if (style.opacity !== '' && Number(style.opacity) === 0) return false;
    }
    ancestor = composedParent(ancestor);
  }
  // In a browser, projected controls without a rendered box must never receive a handle.
  return !hasLayout() || element.getClientRects().length > 0;
}

/**
 * Whether the student can read what a field holds. Stricter than `isVisible`:
 * a field shrunk to a point, pushed off the page or inside closed details is
 * still there to a screen reader, but its value is not on show.
 */
export function isOnShow(element: Element): boolean {
  if (!isVisible(element)) return false;
  if (!hasLayout()) return true;
  if (!element.checkVisibility()) return false;
  const box = element.getBoundingClientRect();
  return box.width > 2 && box.height > 2 && box.right + window.scrollX > 0 && box.bottom + window.scrollY > 0;
}
