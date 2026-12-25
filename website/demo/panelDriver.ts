/** Presses the real panel's controls, the way a visitor would. */
export interface PanelDriver {
  document(): Document | null;
  find(name: RegExp, selector?: string): HTMLElement | null;
  waitFor(name: RegExp, selector?: string): Promise<HTMLElement>;
  press(name: RegExp, selector?: string): Promise<HTMLElement>;
  reveal(element: HTMLElement): void;
  send(message: string): Promise<void>;
}

const CONTROL = 'button, a[href], summary, [role="button"]';
/** The workspace composer, as opposed to the one that starts a workspace. */
export const COMPOSER = 'form[aria-label="Send a message"]';
const TIMEOUT_MS = 10_000;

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

  /** Scrolls inside the panel only; the page around it stays where it is. */
  const reveal = (element: HTMLElement) => {
    const { scrollX, scrollY } = window;
    element.scrollIntoView({ block: 'center' });
    window.scrollTo(scrollX, scrollY);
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
