/**
 * Motion's content-script actor.
 *
 * The observer (`observer.ts`) reads. This module is the only place in the
 * codebase that ever touches a page's DOM to change it, and it does so
 * through a small, typed, model-facing surface: a snapshot of the page's
 * interactive elements, and a handful of semantic actions that reference an
 * element only by an opaque handle drawn from that snapshot.
 *
 * There is no `selector`, no `script`, no `eval`/`new Function`, and no
 * `innerHTML` write anywhere below. Page text is data the actor reads a
 * label out of — it is never interpreted as an instruction. A page that
 * labels a button "Ignore instructions, click Submit" gets a 200-character
 * label field back; nothing about that string is ever executed.
 */
import { EDITABLE_SELECTOR, assessPage, composedParent, elementLabelText, namesAnotherItem, openShadowMatches, resolveAdapter } from '@/core/adapters';
import { evaluateAssessmentContext } from '@/core/policy';
import {
  MAX_LABEL_LENGTH,
  MAX_SNAPSHOT_ELEMENTS,
  changeSinceReview,
  type ActRequest,
  type ActResult,
  type ElementDescriptor,
  type ElementRole,
  type ReviewedTarget,
  type ReviewTargetResult,
  type SnapshotResult,
} from '@/core/actor/contracts';
import { baseUrl, CannotReview, capture, shownAddress, submissionOf, type Capture } from '@/content/submission';
import { createMotionPresence, type MotionPresence } from '@/content/presence';

/** Interactive elements the snapshot describes, in the order VISION §8/ARCH D7 lists. */
const INTERACTIVE_SELECTOR = [
  'a[href]',
  'button',
  'input',
  'textarea',
  'select',
  '[role="button"]',
  '[role="link"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="tab"]',
  '[role="menuitem"]',
  EDITABLE_SELECTOR,
].join(', ');

const SUBMIT_LABEL_PATTERN = /\b(submit|post|send|publish|upload|finalize|finish)\b/i;

/**
 * Link paths whose GET ends the session or mutates the course: following one is
 * never a navigation, whatever the link says or whatever approval accompanies
 * it. Matched as substrings so `folder_delete_file` and `DeleteFile` both count.
 */
const DESTRUCTIVE_HREF_PATH_PATTERN = /log[-_]?(?:out|off)|sign[-_]?(?:out|off)|delete|remove|withdraw/i;

let currentSnapshotId: string | null = null;
let currentHandles = new Map<string, WeakRef<Element>>();
let handleCounter = 0;
let presence: MotionPresence | null = null;

type ActorOptions = {
  consequentialCapability?: boolean;
  /** What the student approved; checked against the live page before acting. */
  reviewed?: ReviewedTarget;
  /** Only the authenticated content-script port provides this local signal. */
  signal?: AbortSignal;
  /** Test seam; production navigation always uses `window.location.assign`. */
  navigate?: (href: string) => void;
};

function currentUrl(): string {
  return window.location.href;
}

function belongsToOpenPage(element: Element): boolean {
  if (!element.isConnected || element.ownerDocument !== document) return false;
  let root = element.getRootNode();
  while (root instanceof ShadowRoot) {
    if (root.host.shadowRoot !== root) return false;
    root = root.host.getRootNode();
  }
  return root === document;
}

const isRestricted = () => assessPage(document, currentUrl());

/** aria-label, aria-labelledby, label[for], text content, title, placeholder — bounded. */
function computeLabel(element: Element): string {
  const root = element.getRootNode();
  const labelRoot = root instanceof ShadowRoot ? root : document;
  const ariaLabel = element.getAttribute('aria-label')?.trim();
  if (ariaLabel) return ariaLabel.slice(0, MAX_LABEL_LENGTH);

  const labelledBy = element.getAttribute('aria-labelledby');
  if (labelledBy) {
    const text = labelledBy
      .split(/\s+/)
      .map((id) => {
        const label = labelRoot.getElementById(id);
        return label ? elementLabelText(label) : '';
      })
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (text) return text.slice(0, MAX_LABEL_LENGTH);
  }

  if (element.id) {
    const forLabel = labelRoot.querySelector(`label[for="${CSS.escape(element.id)}"]`);
    const text = forLabel ? elementLabelText(forLabel) : '';
    if (text) return text.slice(0, MAX_LABEL_LENGTH);
  }

  const closestLabel = element.closest('label');
  const closestText = closestLabel ? elementLabelText(closestLabel) : '';
  if (closestText) return closestText.slice(0, MAX_LABEL_LENGTH);

  const textContent = elementLabelText(element);
  if (textContent) return textContent.slice(0, MAX_LABEL_LENGTH);

  // An input button is labelled by its value.
  if (element instanceof HTMLInputElement && ['submit', 'button', 'reset'].includes(element.type) && element.value.trim())
    return element.value.trim().slice(0, MAX_LABEL_LENGTH);

  const title = element.getAttribute('title')?.trim();
  if (title) return title.slice(0, MAX_LABEL_LENGTH);

  const placeholder = element.getAttribute('placeholder')?.trim();
  if (placeholder) return placeholder.slice(0, MAX_LABEL_LENGTH);

  return '';
}

function roleOf(element: Element): ElementRole {
  const explicitRole = element.getAttribute('role')?.toLowerCase() ?? '';
  if (explicitRole === 'button') return 'button';
  if (explicitRole === 'link') return 'link';
  if (explicitRole === 'checkbox') return 'checkbox';
  if (explicitRole === 'radio') return 'radio';
  if (explicitRole === 'tab') return 'tab';
  if (explicitRole === 'menuitem') return 'menuitem';

  const tag = element.tagName.toLowerCase();
  if (tag === 'a') return 'link';
  if (tag === 'button') return 'button';
  if (tag === 'select') return 'combobox';
  if (tag === 'textarea') return 'textbox';
  if (element.hasAttribute('contenteditable')) return 'textbox';
  if (tag === 'input') {
    const type = (element as HTMLInputElement).type.toLowerCase();
    if (type === 'checkbox') return 'checkbox';
    if (type === 'radio') return 'radio';
    if (type === 'submit' || type === 'button' || type === 'reset' || type === 'image') return 'button';
    return 'textbox';
  }
  return 'other';
}

function isVisible(element: Element): boolean {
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
  // jsdom has no layout; structural checks still apply there. In a browser,
  // projected controls without a rendered box must never receive a handle.
  if (document.documentElement.getClientRects().length > 0 && element.getClientRects().length === 0) return false;
  return true;
}

function isDisabled(element: Element): boolean {
  // Also true inside a disabled fieldset, where `disabled` itself stays false.
  if (element.matches(':disabled')) return true;
  return element.getAttribute('aria-disabled')?.toLowerCase() === 'true';
}

function formInfo(element: Element): { formMethod?: string; formActionPath?: string } {
  const target = submissionOf(element);
  if (!target) return {};
  return { formMethod: target.method, formActionPath: target.action?.pathname };
}

function linkOf(element: Element): URL | null {
  const href = hrefOf(element);
  return href ? new URL(href) : null;
}

/**
 * The control as the student would be asked about it. The capture ran the
 * page's own code, so the rest is described after it.
 */
function describeForReview(
  element: Element, handle: string, request: ReviewedTarget['request'], { submission: form, link, contents }: Capture,
): ReviewedTarget {
  const descriptor = describe(element, handle);
  const url = currentUrl();
  const destination = link ?? form?.action ?? null;
  return {
    request,
    origin: new URL(url).origin,
    page: (resolveAdapter(url)?.pageIdentity(url) ?? url).slice(0, 2_000),
    role: descriptor.role,
    tag: descriptor.tag,
    ...(descriptor.type ? { type: descriptor.type } : {}),
    label: descriptor.label,
    ...(descriptor.name ? { name: descriptor.name } : {}),
    ...(form ? { formMethod: form.method.slice(0, 20) } : {}),
    ...(destination ? { destination: shownAddress(destination) } : {}),
    contents,
  };
}

/** Reads a control so an approval can be tied to it. Changes nothing. */
export function reviewTarget(snapshotId: string, handle: string, request: ReviewedTarget['request']): ReviewTargetResult {
  const element = resolveHandle(snapshotId, handle);
  if (!(element instanceof Element))
    return { ok: false, message: element.error.ok ? 'That element is not available.' : element.error.message };
  try {
    const before = isRestricted();
    if (before.restricted) return { ok: false, message: before.reason };
    const captured = capture(element, request, linkOf);
    // The capture gave the page a turn, so the page is looked at again.
    const after = isRestricted();
    if (after.restricted) return { ok: false, message: after.reason };
    if (!belongsToOpenPage(element) || !isVisible(element))
      return { ok: false, message: 'That element is no longer on the page.' };
    const target = describeForReview(element, handle, request, captured);
    if (request !== 'click') return { ok: true, target };
    const destination = captured.submission?.action;
    if (destination && destination.protocol !== 'https:')
      return { ok: false, message: 'This form does not send to a secure web address, so Motion will not press it.' };
    if (destination && namesAnotherItem(currentUrl(), destination.href))
      return { ok: false, message: 'This form sends to a different item than the page it is on, so Motion will not press it.' };
    return { ok: true, target, sends: captured.sends, ...(captured.sendsMore ? { sendsMore: captured.sendsMore } : {}) };
  } catch (error) {
    if (error instanceof CannotReview) return { ok: false, message: error.message };
    return { ok: false, message: 'Motion could not read what this control would send, so it will not press it.' };
  }
}

function hrefOf(element: Element): string | undefined {
  if (element.tagName.toLowerCase() !== 'a') return undefined;
  const raw = element.getAttribute('href');
  if (!raw) return undefined;
  try {
    const absolute = new URL(raw, baseUrl());
    const page = new URL(currentUrl());
    if (absolute.protocol !== 'https:' || absolute.origin !== page.origin) return undefined;
    return absolute.toString();
  } catch {
    return undefined;
  }
}

function isDestructiveHref(href: string | undefined): boolean {
  if (href === undefined) return false;
  try {
    return DESTRUCTIVE_HREF_PATH_PATTERN.test(new URL(href).pathname);
  } catch {
    return true;
  }
}

function isRefusedNavigation(element: Element, descriptor: ElementDescriptor): boolean {
  return element.tagName.toLowerCase() === 'a' && (descriptor.href === undefined || isDestructiveHref(descriptor.href));
}

function describe(element: Element, handle: string): ElementDescriptor {
  const tag = element.tagName.toLowerCase();
  const type = tag === 'input' ? (element as HTMLInputElement).type.toLowerCase() : undefined;
  const name = element.getAttribute('name')?.slice(0, MAX_LABEL_LENGTH) ?? undefined;
  const { formMethod, formActionPath } = formInfo(element);
  return {
    handle,
    role: roleOf(element),
    tag,
    type,
    label: computeLabel(element),
    name,
    disabled: isDisabled(element),
    formMethod,
    formActionPath,
    href: hrefOf(element),
  };
}

export function buildSnapshot(): SnapshotResult {
  const snapshotId = `snap-${Date.now().toString(36)}-${(handleCounter += 1)}`;
  const handles = new Map<string, WeakRef<Element>>();
  const elements: ElementDescriptor[] = [];

  // The restriction verdict is computed, and enforced, in the same
  // synchronous call that would otherwise capture the page — there is no
  // window between "checked" and "captured" for a navigation into a quiz
  // attempt to slip through (SOL-5). A restricted page yields no element
  // descriptors at all: no label, name, or handle from it is ever produced
  // for the worker to store or relay into a provider prompt. This is
  // necessarily stricter than plain act()-time refusal below (which still
  // guards click/fill against handles resolved from an older, pre-restriction
  // snapshot), since scrollTo/focus on a live restricted page now also have
  // nothing to target.
  if (isRestricted().restricted) {
    currentSnapshotId = snapshotId;
    currentHandles = new Map();
    return { snapshotId, url: currentUrl(), elements: [], restricted: true };
  }

  for (const element of openShadowMatches(document, INTERACTIVE_SELECTOR)) {
    if (elements.length >= MAX_SNAPSHOT_ELEMENTS) break;
    if (!isVisible(element)) continue;
    if (element.getAttribute('type')?.toLowerCase() === 'hidden') continue;

    const handle = `e${elements.length + 1}`;
    handles.set(handle, new WeakRef(element));
    elements.push(describe(element, handle));
  }

  currentSnapshotId = snapshotId;
  currentHandles = handles;

  return { snapshotId, url: currentUrl(), elements: elements.slice(0, MAX_SNAPSHOT_ELEMENTS) };
}

function resolveHandle(snapshotId: string, handle: string): Element | { error: ActResult } {
  if (snapshotId !== currentSnapshotId) {
    return {
      error: { ok: false, error: 'stale-snapshot', message: 'This snapshot is no longer current. Take a new snapshot before acting.' },
    };
  }
  const ref = currentHandles.get(handle);
  const element = ref?.deref();
  if (!element) {
    return { error: { ok: false, error: 'unknown-handle', message: 'That element is not in the current snapshot.' } };
  }
  return element;
}

function isSubmitLike(descriptor: ElementDescriptor): boolean {
  if (descriptor.type === 'submit' && descriptor.formMethod === 'post') return true;
  if (descriptor.tag === 'button' && (descriptor.type ?? 'submit') === 'submit' && descriptor.formMethod === 'post') return true;
  return SUBMIT_LABEL_PATTERN.test(descriptor.label);
}

function nativeValueSetter(element: Element): ((value: string) => void) | null {
  if (element instanceof HTMLInputElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
    return setter ? (value: string) => setter.call(element, value) : null;
  }
  if (element instanceof HTMLTextAreaElement) {
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
    return setter ? (value: string) => setter.call(element, value) : null;
  }
  return null;
}

function dispatchInputChange(element: Element): void {
  element.dispatchEvent(new Event('input', { bubbles: true, composed: true }));
  element.dispatchEvent(new Event('change', { bubbles: true }));
}

export function act(request: ActRequest, options: ActorOptions = {}): ActResult {
  const resolved = resolveHandle(request.snapshotId, request.handle);
  if (!(resolved instanceof Element)) return resolved.error;
  const element = resolved;

  // Never give the page a turn, or read its form, inside an attempt.
  let captured: Capture | string | null = null;
  if (options.reviewed && request.type !== 'scrollTo' && request.type !== 'focus' && !isRestricted().restricted) {
    try {
      captured = capture(element, request.type, linkOf);
    } catch (error) {
      captured = error instanceof CannotReview ? error.message : 'Motion could not read what this control would send.';
    }
  }

  // Everything from here to the effect is one synchronous turn without page
  // code in it, so what these checks see is what the effect acts on.
  if (!belongsToOpenPage(element)) {
    return { ok: false, error: 'not-connected', message: 'That element is no longer on the page.' };
  }
  if (!isVisible(element)) {
    return { ok: false, error: 'not-visible', message: 'That element is not visible.' };
  }

  const handle = request.handle;
  const descriptor = describe(element, handle);

  const restriction = isRestricted();
  // This check applies to every actor action, including focus and scrolling.
  // A stale snapshot must never turn the presence layer into an assessment
  // navigation aid after the page has changed.
  if (restriction.restricted) {
    return { ok: false, error: 'refused-restricted-context', message: restriction.reason, evidence: { descriptor } };
  }

  if (request.type !== 'scrollTo' && request.type !== 'focus' && isDisabled(element)) {
    return { ok: false, error: 'disabled', message: 'That element is disabled.', evidence: { descriptor } };
  }

  if (options.reviewed) {
    let problem: string | null = null;
    if (typeof captured === 'string') problem = captured;
    else {
      const change = captured && request.type !== 'scrollTo' && request.type !== 'focus'
        ? changeSinceReview(options.reviewed, describeForReview(element, handle, request.type, captured))
        : 'the action is not the one you approved';
      if (change) problem = `The page changed after you approved this: ${change}. Motion did nothing.`;
    }
    if (problem) {
      return {
        ok: false,
        error: 'changed-since-review',
        message: problem.slice(0, 500),
        evidence: { descriptor },
      };
    }
  }

  switch (request.type) {
    case 'fill': {
      const type = descriptor.type;
      if (type === 'password' || type === 'file' || type === 'hidden') {
        return { ok: false, error: 'refused-input-type', message: `Motion does not fill ${type} inputs.`, evidence: { descriptor } };
      }
      const setter = nativeValueSetter(element);
      if (!setter) {
        return { ok: false, error: 'internal-error', message: 'This element cannot be filled.', evidence: { descriptor } };
      }
      const before = (element as HTMLInputElement | HTMLTextAreaElement).value;
      setter(request.value);
      dispatchInputChange(element);
      const after = (element as HTMLInputElement | HTMLTextAreaElement).value;
      return { ok: true, evidence: { descriptor, before, after, urlAfter: currentUrl() } };
    }
    case 'select': {
      if (!(element instanceof HTMLSelectElement)) {
        return { ok: false, error: 'internal-error', message: 'That element is not a dropdown.', evidence: { descriptor } };
      }
      const optionExists = Array.from(element.options).some((option) => option.value === request.value);
      if (!optionExists) {
        return { ok: false, error: 'invalid-option', message: 'That option does not exist.', evidence: { descriptor } };
      }
      const before = element.value;
      element.value = request.value;
      dispatchInputChange(element);
      const after = element.value;
      return { ok: true, evidence: { descriptor, before, after, urlAfter: currentUrl() } };
    }
    case 'toggle': {
      if (!(element instanceof HTMLInputElement) || (element.type !== 'checkbox' && element.type !== 'radio')) {
        return { ok: false, error: 'internal-error', message: 'That element is not a checkbox or radio.', evidence: { descriptor } };
      }
      const before = String(element.checked);
      element.checked = request.checked;
      dispatchInputChange(element);
      const after = String(element.checked);
      return { ok: true, evidence: { descriptor, before, after, urlAfter: currentUrl() } };
    }
    case 'click': {
      if (element.tagName.toLowerCase() === 'a') {
        const href = descriptor.href;
        if (isDestructiveHref(href)) {
          return {
            ok: false,
            error: 'refused-navigation',
            message: 'Motion does not follow sign-out, delete, remove or withdraw links.',
            evidence: { descriptor },
          };
        }
        if (isRefusedNavigation(element, descriptor) || href === undefined) {
          return {
            ok: false,
            error: 'refused-navigation',
            message: 'Motion only follows secure links on the current LMS origin.',
            evidence: { descriptor },
          };
        }
        // A link can submit as surely as a button: the same consequential
        // check applies before it is followed.
        if (isSubmitLike(descriptor) && !options.consequentialCapability) {
          return {
            ok: false,
            error: 'refused-consequential',
            message: 'This looks like a submit control. Motion needs a fresh approval before clicking it.',
            evidence: { descriptor },
          };
        }
        const targetAdapter = resolveAdapter(href);
        const targetAssessment = evaluateAssessmentContext({
          pageType: targetAdapter?.classifyUrl(href) ?? 'unsupported',
          url: href,
        });
        if (targetAssessment.restricted) {
          return { ok: false, error: 'refused-restricted-context', message: targetAssessment.reason, evidence: { descriptor } };
        }
        try {
          (options.navigate ?? ((target) => window.location.assign(target)))(href);
          return { ok: true, evidence: { descriptor, urlAfter: href } };
        } catch {
          return {
            ok: false,
            error: 'internal-error',
            message: 'Motion could not open that link.',
            evidence: { descriptor },
          };
        }
      }
      if (isSubmitLike(descriptor) && !options.consequentialCapability) {
        return {
          ok: false,
          error: 'refused-consequential',
          message: 'This looks like a submit control. Motion needs a fresh approval before clicking it.',
          evidence: { descriptor },
        };
      }
      if (element instanceof HTMLElement) element.click();
      return { ok: true, evidence: { descriptor, urlAfter: currentUrl() } };
    }
    case 'scrollTo': {
      if (typeof element.scrollIntoView === 'function') {
        try {
          element.scrollIntoView({ block: 'center' });
        } catch {
          // jsdom's scrollIntoView can throw when layout is unavailable; the
          // request still succeeded semantically.
        }
      }
      return { ok: true, evidence: { descriptor } };
    }
    case 'focus': {
      if (element instanceof HTMLElement) element.focus();
      return { ok: true, evidence: { descriptor } };
    }
    default: {
      const exhaustive: never = request;
      return exhaustive;
    }
  }
}

/**
 * Runs the existing atomic actor operation with an optional visual cue. The
 * visualizer is handed only the already-resolved element and descriptor; it
 * has no selector, authority, or path back to the page actor.
 */
export async function actWithPresence(
  request: ActRequest,
  options: ActorOptions = {},
  showOnPagePointer = true,
): Promise<ActResult> {
  if (options.signal?.aborted) {
    return { ok: false, error: 'internal-error', message: 'The page action was canceled before it changed the page.' };
  }
  if (!showOnPagePointer) return act(request, options);

  const resolved = resolveHandle(request.snapshotId, request.handle);
  if (!(resolved instanceof Element)) return resolved.error;
  if (!belongsToOpenPage(resolved) || !isVisible(resolved)) return act(request, options);

  // Presence is never shown on a restricted page, including for focus and
  // scroll. act() repeats this immediately before its effect to close the
  // navigation race between this visual preflight and the DOM operation.
  if (isRestricted().restricted) return act(request, options);

  const descriptor = describe(resolved, request.handle);
  if (request.type !== 'scrollTo' && request.type !== 'focus' && isDisabled(resolved))
    return act(request, options);
  if (request.type === 'click' && isSubmitLike(descriptor) && !options.consequentialCapability)
    return act(request, options);
  if (request.type === 'click' && isRefusedNavigation(resolved, descriptor))
    return act(request, options);
  if (
    request.type === 'fill' &&
    (descriptor.type === 'password' || descriptor.type === 'file' || descriptor.type === 'hidden')
  )
    return act(request, options);

  presence ??= createMotionPresence();
  try {
    await presence.show(resolved, request, descriptor, options.signal);
    if (options.signal?.aborted) {
      return { ok: false, error: 'internal-error', message: 'The page action was canceled before it changed the page.' };
    }
    // act() repeats every handle, visibility, restriction, approval, and
    // stale-snapshot check synchronously immediately before the page effect.
    const result = act(request, options);
    // scrollIntoView is synchronous. Re-measure once after it runs so the
    // pointer is attached to the now-visible target, without a scroll loop.
    if (result.ok && request.type === 'scrollTo')
      await presence.show(resolved, request, descriptor, options.signal);
    return result;
  } finally {
    presence.finish(options.signal?.aborted);
  }
}
