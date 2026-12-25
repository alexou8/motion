/**
 * What the browser would activate when an element is clicked.
 *
 * A click travels up. Pressing something drawn inside a button presses the
 * button, and pressing a label presses the control it names. A review of the
 * inner element would then describe one thing while the click did another.
 */
import { composedParent } from '@/core/adapters';

function isLinkOrButton(element: Element): boolean {
  const tag = element.tagName.toLowerCase();
  if (tag === 'a' || tag === 'area') return element.hasAttribute('href') || element.hasAttribute('xlink:href');
  return element instanceof HTMLButtonElement
    || (element instanceof HTMLInputElement && ['submit', 'image', 'button', 'reset'].includes(element.type));
}

/** The link or button around an element that a click on it would also press, or null. */
export function controlAround(element: Element): Element | null {
  // Motion follows a link by its address, without a click to travel anywhere.
  if (element.tagName.toLowerCase() === 'a') return null;
  for (let around = composedParent(element); around; around = composedParent(around)) {
    if (isLinkOrButton(around)) return around;
    const named = around instanceof HTMLLabelElement ? around.control : null;
    if (named && named !== element && isLinkOrButton(named)) return named;
  }
  return null;
}
