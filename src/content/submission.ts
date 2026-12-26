/**
 * What pressing a control would send, and where.
 *
 * There is one reading of both, `capture`. It is taken when the student is
 * asked and again in the same turn as the click, and the fingerprint and the
 * list the student reads both come from it, so they cannot disagree. The browser
 * builds the entries (`FormData` with the submitter), so disabled fields,
 * fieldsets, form owners and the button's own value follow the browser's rules
 * rather than a copy of them.
 *
 * Building the entries runs the page's own `formdata` handlers, which can point
 * the form somewhere else. So where it sends is read on both sides of that, and
 * a reading that does not agree with itself is not used.
 *
 * Reads only. Form properties are taken from their prototypes, because a field
 * named "action" replaces `form.action` on the element itself.
 */
import { EDITABLE_SELECTOR, isEditable, openShadowMatches } from '@/core/adapters';
import { MAX_SENT_ENTRIES, MAX_SENT_HIDDEN, MAX_SENT_PREVIEW, type SentEntry } from '@/core/actor/contracts';
import { contentDigest, isSubmitType } from '@/core/policy';
import { controlAround } from '@/content/activation';
import { isOnShow, isVisible, shownText } from '@/content/visibility';

type ReviewedRequest = 'click' | 'fill' | 'select' | 'toggle';

/**
 * Mixed into every digest and never leaves this page, so a digest kept with an
 * approval cannot be used to guess a short value such as a password.
 */
const PAGE_KEY = crypto.randomUUID();

const EDITOR_SELECTOR = `iframe, ${EDITABLE_SELECTOR}`;
const FIELD_SELECTOR = `input, textarea, select, ${EDITOR_SELECTOR}`;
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
export function submitterOf(element: Element): Submitter | null {
  if (element instanceof HTMLButtonElement) return isSubmitType(element.type) && element.form ? element : null;
  if (element instanceof HTMLInputElement) return isSubmitType(element.type) && element.form ? element : null;
  return null;
}

export interface Submission {
  form: HTMLFormElement;
  submitter: Submitter | null;
  method: string;
  /** What the form names. Null when the address cannot be parsed. */
  action: URL | null;
  /** `action` as far as it is used: a form sent in the address replaces its query. */
  address: URL | null;
  target: string;
  encoding: string;
}

function withoutQuery(address: URL): URL {
  const url = new URL(address);
  url.search = '';
  url.hash = '';
  return url;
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
  const stated = effective('method')?.toLowerCase() ?? '';
  // Anything else, the browser sends in the address.
  const method = ['post', 'dialog'].includes(stated) ? stated : 'get';
  return {
    form,
    submitter,
    method,
    action,
    address: action && method === 'get' ? withoutQuery(action) : action,
    target: effective('target') ?? Document.prototype.querySelector.call(document, 'base[target]')?.getAttribute('target') ?? '',
    encoding: `${effective('enctype') ?? ''};${attribute(form, 'accept-charset') ?? ''}`,
  };
}

function entriesOf({ form, submitter }: Submission): [string, FormDataEntryValue][] {
  return [...(submitter ? new FormData(form, submitter) : new FormData(form)).entries()];
}

/** Where the browser goes with these entries. In a form sent in the address, they are the address. */
function destinationOf({ method, action, address }: Submission, entries: [string, FormDataEntryValue][]): URL | null {
  if (method !== 'get' || !address) return action;
  const url = new URL(address);
  url.search = new URLSearchParams(entries.map(([name, value]) => [name, value instanceof File ? value.name : value])).toString();
  return url;
}

const fileText = (file: File): string => `${file.name}:${file.type}:${file.size}:${file.lastModified}`;

/** An editable frame's body, or null for any other frame. */
function editorBody(frame: HTMLIFrameElement): HTMLElement | null {
  try {
    const inner = frame.contentDocument;
    return inner?.body && isEditable(inner) ? inner.body : null;
  } catch {
    return null;
  }
}

/** An editor's markup, with everything the components in it draw in open shadow roots. */
function markupIn(editor: Element): string[] {
  const roots = [editor.shadowRoot, ...Array.from(openShadowMatches(editor, '*'), (inside) => inside.shadowRoot)];
  if (editor.shadowRoot) roots.push(...Array.from(openShadowMatches(editor.shadowRoot, '*'), (inside) => inside.shadowRoot));
  return [editor.innerHTML, ...roots.flatMap((root) => root?.innerHTML ?? [])];
}

/** A field's whole state, including markup in an editor, where a link can change without its text. */
function fieldState(field: Element): unknown {
  if (field instanceof HTMLInputElement)
    return [field.value, field.checked, ...Array.from(field.files ?? [], fileText)];
  if (field instanceof HTMLSelectElement) return Array.from(field.selectedOptions, (option) => option.value);
  if (field instanceof HTMLTextAreaElement) return field.value;
  const editor = field instanceof HTMLIFrameElement ? editorBody(field) : field;
  return editor ? markupIn(editor) : '';
}

/** Fields a page script could gather itself, whether or not the browser would send them. */
function fieldsAround(form: HTMLFormElement | null): Set<Element> {
  if (form)
    return new Set([...Array.from(controlsOf.call(form) as HTMLFormControlsCollection), ...openShadowMatches(form, FIELD_SELECTOR)]);
  // Without a form nothing ties a hidden field to this control.
  return new Set(Array.from(openShadowMatches(document, FIELD_SELECTOR))
    .filter((field) => attribute(field, 'type')?.toLowerCase() !== 'hidden'));
}

/** Why a control cannot be put to the student. The message is theirs to read. */
export class CannotReview extends Error {}

export const INSIDE_ANOTHER = 'This is inside another button or link, which Motion would press as well, so Motion will not press it.';

/** The one reading of a control that both the question and the act rely on. */
export interface Capture {
  submission: Submission | null;
  link: URL | null;
  /** Where the form goes with what it holds now. */
  sendsTo: URL | null;
  /** A digest of everything the action would send, or of the value it would replace. */
  contents: string;
  /** Every entry the student can see on the page, and some of those they cannot. */
  sends: SentEntry[];
  /** Hidden entries left out of `sends`. */
  sendsMore: number;
}

/** Where a control sends, in a form two readings can be compared by. */
function settingsOf(element: Element, linkOf: (element: Element) => URL | null) {
  const submission = submissionOf(element);
  const link = linkOf(element);
  const stated = JSON.stringify([
    link?.href ?? null,
    submission && [submission.action?.href ?? null, submission.method, submission.target, submission.encoding],
    element.tagName, attribute(element, 'type'), attribute(element, 'name'), attribute(element, 'value'),
    element.isConnected, element.matches(':disabled'),
  ]);
  return { submission, link, stated };
}

const digest = (value: unknown): string => contentDigest(`${PAGE_KEY}${JSON.stringify(value)}`);

/** Reads what an action would send or replace. Throws `CannotReview` when no single answer exists. */
export function capture(element: Element, request: ReviewedRequest, linkOf: (element: Element) => URL | null): Capture {
  const before = settingsOf(element, linkOf);
  if (request !== 'click') return { ...before, sendsTo: null, contents: digest(fieldState(element)), sends: [], sendsMore: 0 };
  const sent = (list: [string, FormDataEntryValue][]) => list.map(([name, value]) => [name, value instanceof File ? fileText(value) : value]);
  let entries: [string, FormDataEntryValue][] = [];
  let steady = true;
  try {
    if (before.submission) {
      entries = entriesOf(before.submission);
      // The browser builds them once more when it sends. A page that answers
      // differently each time has no answer to approve.
      steady = JSON.stringify(sent(entries)) === JSON.stringify(sent(entriesOf(before.submission)));
    }
  } catch {
    throw new CannotReview('Motion could not read what this control would send, so it will not press it.');
  }
  // Page code has just run. Everything below is read after it, in one go.
  const after = settingsOf(element, linkOf);
  if (!steady || after.stated !== before.stated || after.submission?.form !== before.submission?.form
    || after.submission?.submitter !== before.submission?.submitter)
    throw new CannotReview('This control changed while Motion was reading what it would send, so Motion will not press it.');
  if (controlAround(element)) throw new CannotReview(INSIDE_ANOTHER);
  const { submission, link } = after;
  return {
    submission,
    link,
    sendsTo: submission && destinationOf(submission, entries),
    contents: digest([
      after.stated,
      sent(entries),
      Array.from(fieldsAround(submission?.form ?? null), (field) =>
        [attribute(field, 'name') ?? field.id, field.matches(':disabled'), fieldState(field)]),
    ]),
    ...listed([...(submission ? shownEntries(submission, entries) : []), ...editorsIn(submission?.form ?? null)]),
  };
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

/** Nothing the student can see may be left out; what the page hides may only be counted. */
function listed(entries: SentEntry[]): Pick<Capture, 'sends' | 'sendsMore'> {
  const hidden = entries.filter(({ kind }) => kind === 'hidden');
  if (entries.length - hidden.length > MAX_SENT_ENTRIES)
    throw new CannotReview('This form sends more answers than Motion can show you, so Motion will not press it. Check it and press it yourself.');
  const named = new Set(hidden.slice(0, MAX_SENT_HIDDEN));
  return {
    sends: entries.filter((entry) => entry.kind !== 'hidden' || named.has(entry)),
    sendsMore: hidden.length - named.size,
  };
}

const lines = (text: string): string => text.replace(/\r\n?/g, '\n');

/** What the student can see a control holding, or null when that must not be shown. */
function visibleValues(control: Element): string[] | null {
  if (!isOnShow(control)) return null;
  if (control instanceof HTMLInputElement) {
    const secret = ['hidden', 'password'].includes(control.type)
      || /password|one-time-code/i.test(attribute(control, 'autocomplete') ?? '');
    return secret ? null : [control.value];
  }
  if (control instanceof HTMLTextAreaElement || control instanceof HTMLButtonElement) return [control.value];
  if (control instanceof HTMLSelectElement) return Array.from(control.selectedOptions, (option) => option.value);
  // A component is as readable as the fields inside it. A closed one cannot be asked.
  const inside = control.shadowRoot ? Array.from(openShadowMatches(control.shadowRoot, 'input, textarea, select'), visibleValues) : [null];
  return inside.some((values) => values === null) ? null : inside.flatMap((values) => values ?? []);
}

/**
 * The entries, for the student to read. Hidden values and passwords are named
 * but never copied off the page: they can hold session tokens. A name says
 * nothing about where a value came from, so a value is shown only when a control
 * of that name visibly holds it and no hidden field shares the name.
 */
function shownEntries({ form, submitter }: Submission, entries: [string, FormDataEntryValue][]): SentEntry[] {
  const controls = new Set([...Array.from(controlsOf.call(form) as HTMLFormControlsCollection), ...(submitter ? [submitter] : [])]
    .filter((control) => !control.matches('fieldset, output, object')));
  const sent: SentEntry[] = [];
  for (const [name, value] of entries) {
    if (value instanceof File) {
      if (value.name || value.size) sent.push(preview(name, 'file', value.name));
      continue;
    }
    const named = [...controls].filter((control) => attribute(control, 'name') === name);
    const visible = named.map(visibleValues);
    const readable = visible.every((values) => values !== null)
      && visible.some((values) => values?.some((shown) => lines(shown) === lines(value)));
    if (!readable) sent.push(preview(name, 'hidden'));
    else sent.push(preview(name, named.length === 1 && named[0] === submitter ? 'button' : 'text', value));
  }
  return sent;
}

/** What an editor shows, and a mention of whatever else is in it. */
function editorEntries(name: string, editor: Element, onShow: boolean): SentEntry[] {
  const { text, more } = onShow ? shownText(editor) : { text: '', more: true };
  return [...(text.trim() ? [preview(name, 'editor', text)] : []), ...(more ? [preview(name, 'hidden')] : [])];
}

/** Text in editors, which a page sends with its own code rather than as a field. */
function editorsIn(form: HTMLFormElement | null): SentEntry[] {
  const found: SentEntry[] = [];
  for (const editor of openShadowMatches(form ?? document, EDITOR_SELECTOR)) {
    const name = attribute(editor, 'aria-label') ?? attribute(editor, 'title') ?? attribute(editor, 'name') ?? '';
    if (!(editor instanceof HTMLIFrameElement)) {
      if (editor.textContent?.trim() || editor.shadowRoot) found.push(...editorEntries(name, editor, isOnShow(editor)));
      continue;
    }
    const body = editorBody(editor);
    // The frame and the page inside it each have a say in what is seen.
    if (body?.textContent?.trim()) found.push(...editorEntries(name, body, isOnShow(editor) && isVisible(body)));
    else if (form && !frameIsReadable(editor)) found.push(preview(name, 'unreadable'));
  }
  return found;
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
