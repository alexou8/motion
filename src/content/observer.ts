/**
 * Motion's content-script observer.
 *
 * It runs inside a page Motion does not control. It reads, and it reports.
 * Extraction is a pure `(url, document) -> domain` call. The actor
 * (`actor.ts`) is the only part of the content script that ever changes a
 * page; this module never does.
 */
import { resolveAdapter } from '@/core/adapters';
import { boundedVisibleText, boundedWarning } from '@/core/adapters/dom';
import { evaluateAssessmentContext } from '@/core/policy';
import type { Message } from '@/core/messaging';
import { LIMITS } from '@/core/messaging/contracts';

/** Milliseconds of DOM quiet before a page counts as rendered. */
const SETTLE_MS = 400;

/**
 * Longest wait before observing anyway. A page with a clock, a live region or
 * any other continuous churn never goes quiet, and without a ceiling the
 * re-observe this mechanism exists for would never run at all.
 */
const SETTLE_MAX_MS = 3_000;

let lastObservation = '';

/**
 * After the extension reloads or updates, this script keeps running in the page
 * but its runtime is gone: `chrome.runtime.id` is undefined and every
 * `sendMessage` throws "Extension context invalidated". Nothing can be reported
 * again, so the script stops watching rather than throwing on every settle.
 */
function isContextInvalidated(error: unknown): boolean {
  if (typeof chrome === 'undefined' || !chrome.runtime?.id) return true;
  return /extension context invalidated/i.test(error instanceof Error ? error.message : String(error));
}

function send(message: Message): void {
  try {
    // A rejection means the worker is asleep or the panel is closed; neither
    // is worth surfacing to the student on a page they are reading.
    void chrome.runtime.sendMessage(message).catch((error: unknown) => {
      if (isContextInvalidated(error)) teardown();
    });
  } catch (error) {
    if (isContextInvalidated(error)) teardown();
  }
}

function currentUrl(): string {
  // location.href rather than anything the page can set, and re-read each time
  // because these are single-page apps that navigate without a reload.
  return window.location.href;
}

/**
 * Look at the page and report what kind it is. Runs on load and after
 * client-side navigation.
 */
function observe(): void {
  const url = currentUrl();
  const adapter = resolveAdapter(url);
  if (!adapter) return;

  const detection = adapter.detectPage({
    url,
    document,
    now: new Date(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  });
  if (!detection) return;

  // Restricted mode is decided here, before anything is read into a payload,
  // so an assessment page's content never leaves the tab at all.
  const assessment = evaluateAssessmentContext({
    pageType: detection.pageType,
    url,
    pageTitle: document.title,
    visibleText: boundedVisibleText(document),
  });

  // D2L renders its web components after document_idle, so the same page is
  // observed several times as it settles. Only a change in what Motion would
  // show is worth a message; repeating the previous observation would churn
  // the panel and the worker for no new information.
  const signature = [
    url,
    detection.pageType,
    detection.confidence,
    assessment.restricted,
    document.title,
    // Warnings are part of the payload: a page that reports a partial load and
    // then resolves it must not keep the stale warning in the panel.
    detection.warnings.join('\u001f'),
  ].join('\u0000');
  if (signature === lastObservation) return;
  lastObservation = signature;

  send({
    type: 'page-observed',
    url,
    pageType: detection.pageType,
    title: document.title.slice(0, 500),
    detectionConfidence: detection.confidence,
    warnings: detection.warnings.slice(0, LIMITS.warningCount).map(boundedWarning),
    restricted: assessment.restricted,
  });
}

/** Full extraction, only when the worker asks and only when not restricted. */
export function extract(requestId: string): void {
  const url = currentUrl();
  const adapter = resolveAdapter(url);
  if (!adapter) return;

  const now = new Date();
  const input = {
    url,
    document,
    now,
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };

  const detection = adapter.detectPage(input);
  const assessment = evaluateAssessmentContext({
    pageType: detection?.pageType ?? 'unsupported',
    url,
    pageTitle: document.title,
    visibleText: boundedVisibleText(document),
  });
  if (assessment.restricted) {
    send({
      type: 'extraction-result',
      requestId,
      url,
      course: null,
      tasks: [],
      dateMentions: [],
      content: null,
      warnings: [assessment.reason],
    });
    return;
  }

  const extractedTasks = adapter.extractTasks(input);
  const warnings = [...(detection?.warnings ?? [])];
  let tasks = extractedTasks;
  if (tasks.length > LIMITS.taskCount) {
    // A large lecture index must not make the whole response fail validation,
    // nor crowd out a genuine deadline near the end of the page.
    tasks = [...tasks]
      .sort(
        (a, b) =>
          Number(Boolean(b.due.iso || b.due.raw.trim())) -
          Number(Boolean(a.due.iso || a.due.raw.trim())),
      )
      .slice(0, LIMITS.taskCount);
    warnings.unshift(
      `This page has ${extractedTasks.length} items. Motion read ${LIMITS.taskCount}, prioritizing deadline evidence. Open a smaller module to read the remaining materials.`,
    );
  }

  send({
    type: 'page-observed',
    url,
    pageType: detection?.pageType ?? 'unsupported',
    title: document.title.slice(0, LIMITS.title),
    detectionConfidence: detection?.confidence ?? 'low',
    restricted: false,
    warnings: warnings.slice(0, LIMITS.warningCount).map(boundedWarning),
  });

  send({
    type: 'extraction-result',
    requestId,
    url,
    course: adapter.extractCourse(input),
    tasks,
    dateMentions: adapter.extractDateMentions(input),
    content: adapter.extractPageContent(input),
    warnings: warnings.slice(0, LIMITS.warningCount).map(boundedWarning),
  });
}

/**
 * Returns the page's content for the worker to analyse. Refuses on a restricted
 * page, so instructions are never harvested from a graded attempt.
 */
export function readContent(): { content: unknown } | { refused: string } {
  const url = currentUrl();
  const adapter = resolveAdapter(url);
  if (!adapter) return { refused: 'Motion does not support this page.' };

  const input = {
    url,
    document,
    now: new Date(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
  const detection = adapter.detectPage(input);
  const assessment = evaluateAssessmentContext({
    pageType: detection?.pageType ?? 'unsupported',
    url,
    pageTitle: document.title,
    visibleText: boundedVisibleText(document),
  });
  if (assessment.restricted) return { refused: assessment.reason };

  return { content: adapter.extractPageContent(input) };
}

/**
 * D2L navigates without a full page load, so the URL can change under a
 * long-lived content script. Polling the URL is cruder than the Navigation API
 * but works in every Chrome version Motion supports, and the cost is one
 * string comparison per second.
 */
let lastUrl = currentUrl();
let urlPoll: ReturnType<typeof setInterval> | undefined;
let observerStarted = false;
/** Set once the extension context is gone; nothing restarts after that. */
let orphaned = false;

function startUrlPoll(): void {
  if (orphaned || urlPoll !== undefined) return;
  urlPoll = setInterval(() => {
    const url = currentUrl();
    if (url === lastUrl) return;
    lastUrl = url;
    observe();
  }, 1_000);
}

function stopUrlPoll(): void {
  if (urlPoll === undefined) return;
  clearInterval(urlPoll);
  urlPoll = undefined;
}

/**
 * `document_idle` fires before D2L's web components have rendered, so the first
 * look at an assignment list can see an empty skeleton. Rather than guess at a
 * delay, watch the document and re-observe once it has been quiet for a moment.
 * `observe()` is a pure read and reports only when the observation changed, so
 * running it again is free when the page was already settled.
 */
let settleTimer: ReturnType<typeof setTimeout> | undefined;
let settleDeadline: ReturnType<typeof setTimeout> | undefined;

function settled(): void {
  if (settleTimer !== undefined) clearTimeout(settleTimer);
  if (settleDeadline !== undefined) clearTimeout(settleDeadline);
  settleTimer = undefined;
  settleDeadline = undefined;
  observe();
}

const settleObserver = new MutationObserver(() => {
  if (settleTimer !== undefined) clearTimeout(settleTimer);
  settleTimer = setTimeout(settled, SETTLE_MS);
  if (settleDeadline === undefined) settleDeadline = setTimeout(settled, SETTLE_MAX_MS);
});

/**
 * `characterData` as well as `childList`: D2L swaps the text of an existing
 * node — "Loading" becoming a quiz's own controls — without touching the
 * structure, and that changes what kind of page this is.
 */
function watchPage(): void {
  if (orphaned || !document.documentElement) return;
  settleObserver.observe(document.documentElement, {
    childList: true,
    subtree: true,
    characterData: true,
  });
}

function stopWatchingPage(): void {
  settleObserver.disconnect();
  if (settleTimer !== undefined) clearTimeout(settleTimer);
  if (settleDeadline !== undefined) clearTimeout(settleDeadline);
  settleTimer = undefined;
  settleDeadline = undefined;
}

// Coming back through the back/forward cache does not re-run the script, and
// the service worker may have been suspended meanwhile: re-announce the page.
// Only on a restore -- pageshow also fires on an ordinary load, where observe()
// has already run and a second identical report would be noise.
function onPageShow(event: PageTransitionEvent): void {
  if (!event.persisted) return;
  // A restore reuses the document that pagehide tore down, so start watching
  // again before reporting: otherwise the page is observed once and then never
  // again for as long as the student stays on it.
  watchPage();
  startUrlPoll();
  lastObservation = '';
  observe();
}
window.addEventListener('pageshow', onPageShow);

// Returning to a tab is the other moment the panel may be showing something
// else: the worker keeps one observation for all tabs, so the visible tab
// re-announces itself.
function onVisibilityChange(): void {
  if (document.visibilityState !== 'visible') return;
  lastObservation = '';
  observe();
}
document.addEventListener('visibilitychange', onVisibilityChange);

// Leave the page as we found it: stop watching before it is frozen or unloaded,
// so the observer and the poll cannot hold a bfcache entry open.
function onPageHide(): void {
  stopWatchingPage();
  stopUrlPoll();
}
window.addEventListener('pagehide', onPageHide);

/** Permanent: an orphaned script has no runtime to report to, ever again. */
function teardown(): void {
  orphaned = true;
  stopWatchingPage();
  stopUrlPoll();
  window.removeEventListener('pageshow', onPageShow);
  document.removeEventListener('visibilitychange', onVisibilityChange);
  window.removeEventListener('pagehide', onPageHide);
}

/** Wires up the observer: first look, URL polling, DOM settle watching, bfcache/visibility handling. */
export function initObserver(): void {
  if (observerStarted) return;
  observerStarted = true;
  observe();
  startUrlPoll();
  watchPage();
}
