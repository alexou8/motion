/**
 * What pressing a control would send, and where.
 *
 * There is one definition of both. It is read when the student is asked and
 * again in the same turn as the click, so an approval and the act it allows
 * cannot disagree about it. The browser builds the entries (`FormData` with the
 * submitter), so disabled fields, fieldsets, form owners and the button's own
 * value follow the browser's rules rather than a copy of them.
 *
 * Reads only. Form properties are taken from their prototypes, because a field
 * named "action" replaces `form.action` on the element itself.
 */
import { elementLabelText, openShadowMatches } from '@/core/adapters';
import { MAX_SENT_ENTRIES, MAX_SENT_PREVIEW, type SentEntry } from '@/core/actor/contracts';
import { contentDigest } from '@/core/policy';

type ReviewedRequest = 'click' | 'fill' | 'select' | 'toggle';

/**
 * Mixed into every digest and never leaves this page, so a digest kept with an
 * approval cannot be used to guess a short value such as a password.
 */
const PAGE_KEY = crypto.randomUUID();

const FIELD_SELECTOR = 'input, textarea, select, iframe, [contenteditable=""], [contenteditable="true"]';
const EDITOR_SELECTOR = 'iframe, [contenteditable=""], [contenteditable="true"]';
const SECRET_PARAM = /token|csrf|xsrf|hash|sig|session|auth|secret|key|pass/i;

const baseUriOf = Object.getOwnPropertyDescriptor(Node.prototype, 'baseURI')!.get!;
const controlsOf = Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, 'elements')!.get!;
const documentUrlOf = Object.getOwnPropertyDescriptor(Document.prototype, 'URL')!.get!;
const attribute = (element: Element, name: string): string | null => Element.prototype.getAttribute.call(element, name);

/** The address relative links and forms on this page start from. */
export function baseUrl(): string {
  const url = window.location.href;
  if (documentUrlOf.call(document) === url) return baseUriOf.call(document) as string;
  // Only where the page's address is simulated, as in the web demo.
  const href = Document.prototype.querySelector.call(document, 'base[href]')?.getAttribute('href');
  return href ? new URL(href, url).href : url;
}

export function formOf(element: Element): HTMLFormElement | null {
  const owner = (element as { form?: unknown }).form;
  return owner instanceof HTMLFormElement ? owner : element.closest('form');
}

type Submitter = HTMLButtonElement | HTMLInputElement;

/** The control as a submitter of its form, or null when the browser would not submit for it. */
function submitterOf(element: Element): Submitter | null {
  if (element instanceof HTMLButtonElement) return element.type === 'submit' && element.form ? element : null;
  if (element instanceof HTMLInputElement) return ['submit', 'image'].includes(element.type) && element.form ? element : null;
  return null;
}

export interface Submission {
  form: HTMLFormElement;
  submitter: Submitter | null;
  method: string;
  /** Null when the address cannot be parsed. */
  action: URL | null;
  target: string;
  encoding: string;
}

/** Where the form sends, honouring everything the pressed button overrides. */
export function submissionOf(element: Element): Submission | null {
  const form = formOf(element);
  if (!form) return null;
  const submitter = submitterOf(element);
  const effective = (name: string) =>
    (submitter ? attribute(submitter, `form${name}`) : null) ?? attribute(form, name);
  const address = effective('action')?.trim();
  let action: URL | null = null;
  try {
    // An empty address means the page itself, not the base address.
    action = address ? new URL(address, baseUrl()) : new URL(window.location.href);
  } catch {
    // Left null: an address the browser cannot parse goes nowhere.
  }
  return {
    form,
    submitter,
    method: (effective('method') ?? 'get').toLowerCase(),
    action,
    target: effective('target') ?? Document.prototype.querySelector.call(document, 'base[target]')?.getAttribute('target') ?? '',
    encoding: `${effective('enctype') ?? ''};${attribute(form, 'accept-charset') ?? ''}`,
  };
}

function entriesOf({ form, submitter }: Submission): [string, FormDataEntryValue][] {
  return [...(submitter ? new FormData(form, submitter) : new FormData(form)).entries()];
}

const fileText = (file: File): string => `${file.name}:${file.type}:${file.size}:${file.lastModified}`;

/** An editable frame's body, or null for any other frame. */
function editorBody(frame: HTMLIFrameElement): HTMLElement | null {
  try {
    const inner = frame.contentDocument;
    return inner?.body && (inner.designMode === 'on' || inner.body.isContentEditable || inner.body.getAttribute('contenteditable') === 'true')
      ? inner.body
      : null;
  } catch {
    return null;
  }
}

/** A field's whole state, including markup in an editor, where a link can change without its text. */
function fieldState(field: Element): unknown {
  if (field instanceof HTMLInputElement)
    return [field.value, field.checked, ...Array.from(field.files ?? [], fileText)];
  if (field instanceof HTMLSelectElement) return Array.from(field.selectedOptions, (option) => option.value);
  if (field instanceof HTMLTextAreaElement) return field.value;
  if (field instanceof HTMLIFrameElement) return editorBody(field)?.innerHTML ?? '';
  return field.innerHTML;
}

/** Fields a page script could gather itself, whether or not the browser would send them. */
function fieldsAround(form: HTMLFormElement | null): Set<Element> {
  if (form)
    return new Set([...Array.from(controlsOf.call(form) as HTMLFormControlsCollection), ...openShadowMatches(form, FIELD_SELECTOR)]);
  // Without a form nothing ties a hidden field to this control.
  return new Set(Array.from(openShadowMatches(document, FIELD_SELECTOR))
    .filter((field) => attribute(field, 'type')?.toLowerCase() !== 'hidden'));
}

/** A digest of everything the action would send, or of the value it would replace. */
export function contentsOf(element: Element, request: ReviewedRequest, link: URL | null): string {
  const digest = (value: unknown) => contentDigest(`${PAGE_KEY}${JSON.stringify(value)}`);
  if (request !== 'click') return digest(fieldState(element));
  const submission = submissionOf(element);
  return digest([
    link?.href ?? null,
    submission && [submission.action?.href ?? null, submission.method, submission.target, submission.encoding],
    submission && entriesOf(submission).map(([name, value]) => [name, value instanceof File ? fileText(value) : value]),
    Array.from(fieldsAround(submission?.form ?? null), (field) =>
      [attribute(field, 'name') ?? field.id, field.matches(':disabled'), fieldState(field)]),
  ]);
}

function preview(name: string, kind: SentEntry['kind'], text = ''): SentEntry {
  const value = text.replace(/\s+/g, ' ').trim();
  return {
    name: name.slice(0, 200),
    kind,
    value: value.slice(0, MAX_SENT_PREVIEW),
    ...(value ? { length: value.length } : {}),
  };
}

/**
 * What a click would send, for the student to read. Hidden values and passwords
 * are named but never copied off the page: they can hold session tokens.
 */
export function sentBy(element: Element): SentEntry[] {
  const submission = submissionOf(element);
  const sent: SentEntry[] = [];
  if (submission) {
    const controls = Array.from(controlsOf.call(submission.form) as HTMLFormControlsCollection);
    for (const [name, value] of entriesOf(submission)) {
      const named = controls.filter((control) => attribute(control, 'name') === name);
      const readable = named.length > 0 && named.every((control) =>
        !(control instanceof HTMLInputElement && ['hidden', 'password'].includes(control.type)));
      if (value instanceof File) {
        if (value.name || value.size) sent.push(preview(name, 'file', value.name));
      } else if (submission.submitter && attribute(submission.submitter, 'name') === name) sent.push(preview(name, 'button', value));
      else sent.push(readable ? preview(name, 'text', value) : preview(name, 'hidden'));
    }
  }
  const around = submission?.form ?? document;
  for (const editor of openShadowMatches(around, EDITOR_SELECTOR)) {
    const name = attribute(editor, 'aria-label') ?? attribute(editor, 'title') ?? attribute(editor, 'name') ?? '';
    if (!(editor instanceof HTMLIFrameElement)) {
      const text = elementLabelText(editor, 20_000);
      if (text) sent.push(preview(name, 'editor', text));
      continue;
    }
    const body = editorBody(editor);
    if (body?.textContent?.trim()) sent.push(preview(name, 'editor', body.textContent));
    else if (submission && !frameIsReadable(editor)) sent.push(preview(name, 'unreadable'));
  }
  return sent.slice(0, MAX_SENT_ENTRIES);
}

function frameIsReadable(frame: HTMLIFrameElement): boolean {
  try {
    return frame.contentDocument !== null;
  } catch {
    return false;
  }
}

/** An address the student can check, with anything that looks like a credential masked. */
export function shownAddress(url: URL): string {
  const query = new URLSearchParams(url.search);
  for (const name of [...query.keys()]) if (SECRET_PARAM.test(name)) query.set(name, 'hidden');
  const search = query.toString();
  return `${url.origin}${url.pathname}${search ? `?${search}` : ''}`.slice(0, 2_000);
}
