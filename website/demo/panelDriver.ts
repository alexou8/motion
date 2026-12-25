/** Presses the real panel's controls, the way a visitor would. */
export interface PanelDriver {
  document(): Document | null;
  find(name: RegExp, selector?: string): HTMLElement | null;
  waitFor(name: RegExp, selector?: string): Promise<HTMLElement>;
  press(name: RegExp, selector?: string): Promise<HTMLElement>;
  /** Scrolls the panel to an element: into the middle, or to the top with everything after it. */
  reveal(element: HTMLElement, to?: 'center' | 'start'): void;
  send(message: string): Promise<void>;
}

const CONTROL = 'button, a[href], summary, [role="button"]';
/** The workspace composer, as opposed to the one that starts a workspace. */
export const COMPOSER = 'form[aria-label="Send a message"]';
const TIMEOUT_MS = 10_000;
/** A little air, so a heading brought to the top does not touch the panel's tabs. */
const START_GAP_PX = 8;

export function until<T>(read: () => T | null | undefined | false, what: string): Promise<T> {
  const startedAt = Date.now();
  return new Promise((resolve, reject) => {
    const check = () => {
      const value = read();
      if (value) resolve(value);
      else if (Date.now() - startedAt > TIMEOUT_MS) reject(new Error(`Timed out waiting for ${what}.`));
      else setTimeout(check, 60);
    };
    check();
  });
}

function nameOf(element: Element): string {
  return (element.getAttribute('aria-label') ?? element.textContent ?? '').replace(/\s+/g, ' ').trim();
}

export function createPanelDriver(frame: () => HTMLIFrameElement | null): PanelDriver {
  const doc = () => frame()?.contentDocument ?? null;
  const find = (name: RegExp, selector = CONTROL) =>
    [...(doc()?.querySelectorAll<HTMLElement>(selector) ?? [])].find(
      (element) =>
        name.test(nameOf(element)) &&
        !(element as HTMLButtonElement).disabled &&
        element.getClientRects().length > 0,
    ) ?? null;
  const waitFor = (name: RegExp, selector?: string) =>
    until(() => find(name, selector), `${name.source} in the panel`);

  /**
   * Scrolls the panel's own list and nothing around it. `scrollIntoView` moves
   * every ancestor, including the shell that keeps the panel's tabs in place.
   */
  const reveal = (element: HTMLElement, to: 'center' | 'start' = 'center') => {
    const { documentElement, defaultView } = element.ownerDocument;
    let scroller = element.parentElement;
    while (scroller && !/auto|scroll/.test(defaultView!.getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    scroller ??= documentElement;
    const box = element.getBoundingClientRect();
    const above = to === 'start' ? START_GAP_PX : (scroller.clientHeight - box.height) / 2;
    scroller.scrollTop += box.top - scroller.getBoundingClientRect().top - above;
  };

  return {
    document: doc,
    find,
    waitFor,
    reveal,
    async press(name, selector) {
      const element = await waitFor(name, selector);
      reveal(element);
      element.click();
      return element;
    },
    async send(message) {
      const box = await until(
        () => doc()?.querySelector<HTMLTextAreaElement>(`${COMPOSER} textarea:not([disabled])`),
        'the message box',
      );
      const view = box.ownerDocument.defaultView as Window & typeof globalThis;
      Object.getOwnPropertyDescriptor(view.HTMLTextAreaElement.prototype, 'value')!.set!.call(box, message);
      box.dispatchEvent(new view.Event('input', { bubbles: true }));
      (await waitFor(/^Send$/, `${COMPOSER} button`)).click();
      // The panel clears the box once the worker has taken the message.
      await until(() => box.value === '' || !box.isConnected, 'the message to send');
    },
  };
}
