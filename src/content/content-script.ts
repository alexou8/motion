/**
 * Motion's content script entry point.
 *
 * Wires together the observer (`observer.ts`, read-only) and the actor
 * (`actor.ts`, the only code here that ever changes a page) behind a single
 * validated message listener. See ARCH D7 / VISION §8.
 */
import { actWithPresence, buildSnapshot, reviewTarget } from '@/content/actor';
import { extract, initObserver, readContent } from '@/content/observer';
import { contentRequestSchema } from '@/core/messaging';
import { ACTOR_PORT_NAME, actorPortRequestSchema, actorPortResponseSchema, type ActRequest } from '@/core/actor/contracts';
import { discoverAllCourses } from './d2lDiscovery';
import { assessPage, resolveAdapter } from '@/core/adapters';
import { boundedVisibleText } from '@/core/adapters/dom';

/**
 * Recently consumed actor nonces, oldest first. Bounded so a long-lived tab
 * does not grow it without limit. The worker mints a fresh random nonce for
 * each request and sends it over a fresh, sender-verified port, so this window
 * is a local replay check layered on that, not the only defense.
 */
export const MAX_CONSUMED_ACTOR_NONCES = 256;
const consumedActorNonces = new Set<string>();

/** Records `nonce` as used. False when it was already used within the window. */
export function consumeActorNonce(nonce: string): boolean {
  if (consumedActorNonces.has(nonce)) return false;
  consumedActorNonces.add(nonce);
  // A Set iterates in insertion order, so the first entry is the oldest.
  while (consumedActorNonces.size > MAX_CONSUMED_ACTOR_NONCES) {
    const oldest = consumedActorNonces.values().next().value;
    if (oldest === undefined) break;
    consumedActorNonces.delete(oldest);
  }
  return true;
}

/**
 * Handles a request sent to the page-adjacent content script.
 *
 * Shape validation is not authentication: only the extension's own service
 * worker may send inward requests, and a message carrying a tab sender is
 * treated as page-adjacent traffic rather than privileged worker traffic.
 */
export function handleContentRequest(
  raw: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void,
): boolean | undefined {
  if (sender.id !== chrome.runtime.id || sender.tab !== undefined) return undefined;

  // The only instructions this script accepts, validated rather than cast.
  // Untrusted page content never reaches this parse — it only ever flows
  // outward, from the content script to the worker.
  const parsed = contentRequestSchema.safeParse(raw);
  if (!parsed.success) return undefined;

  switch (parsed.data.type) {
    case 'motion:extract':
      extract(parsed.data.requestId ?? crypto.randomUUID());
      return undefined;
    case 'motion:extract-content':
      sendResponse(readContent());
      return undefined;
    case 'motion:snapshot':
      sendResponse(buildSnapshot());
      return undefined;
    case 'motion:review-target':
      sendResponse(reviewTarget(parsed.data.snapshotId, parsed.data.handle, parsed.data.request));
      return undefined;
    case 'motion:discover-deadlines':
      {
        const url = window.location.href;
        const adapter = resolveAdapter(url);
        const assessment = assessPage(document, url);
        if (assessment.restricted) {
          sendResponse({ kind: 'refused', message: assessment.reason });
          return undefined;
        }
        const pageType = adapter?.detectPage({ url, document, now: new Date(), timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone })?.pageType ?? 'unsupported';
        void discoverAllCourses({ origin: window.location.origin, page: { url, pageType, title: document.title, text: boundedVisibleText(document) }, now: () => new Date(), timeZone: () => Intl.DateTimeFormat().resolvedOptions().timeZone, fetch: window.fetch.bind(window) }).then(sendResponse);
      }
      return true;
    default:
      return undefined;
  }
}

chrome.runtime.onMessage.addListener((raw: unknown, sender, sendResponse) => {
  return handleContentRequest(raw, sender, sendResponse);
});

initObserver();

/**
 * D-ACTOR-2 (SOL-1): the actor channel is opened by the worker, never by
 * this content script.
 *
 * A content-script-initiated `chrome.runtime.connect` port is delivered to
 * every extension context listening for `runtime.onConnect`, not only the
 * worker. A compromised or malicious extension page could therefore receive
 * a caller-chosen capability. The content script never opens that channel.
 *
 * Instead this script only accepts a port the worker opens toward this
 * specific tab with `chrome.tabs.connect(tabId, {name: ACTOR_PORT_NAME})`.
 * Extension pages can also open tabs.connect, so this script verifies the
 * browser-provided `sender` before accepting it:
 *   - `sender.id === chrome.runtime.id` (this extension, not another one)
 *   - `sender.tab === undefined` (the worker has no tab; a spoofed sender
 *     claiming to be a tab would prove it is not the service worker)
 *   - `sender.url` equals this extension's built service-worker URL,
 *     resolved from the manifest at runtime rather than hardcoded, so a
 *     renamed or moved build output can't silently disable the check.
 * A port failing any of these is disconnected immediately and never wired
 * to `act()`.
 */
const background = chrome.runtime.getManifest().background;
const workerServiceWorkerPath = background && 'service_worker' in background ? background.service_worker : undefined;
const workerSenderUrl = workerServiceWorkerPath ? chrome.runtime.getURL(workerServiceWorkerPath) : undefined;

function isAuthenticWorkerPort(port: chrome.runtime.Port): boolean {
  const sender = port.sender;
  return (
    port.name === ACTOR_PORT_NAME &&
    sender !== undefined &&
    sender.id === chrome.runtime.id &&
    sender.tab === undefined &&
    workerSenderUrl !== undefined &&
    sender.url === workerSenderUrl
  );
}

if (typeof chrome.runtime.onConnect?.addListener === 'function') {
  chrome.runtime.onConnect.addListener((port: chrome.runtime.Port) => {
    if (!isAuthenticWorkerPort(port)) {
      port.disconnect();
      return;
    }
    let connected = true;
    const activeActions = new Set<AbortController>();
    port.onDisconnect.addListener(() => {
      connected = false;
      for (const controller of activeActions) controller.abort();
      activeActions.clear();
    });
    port.onMessage.addListener((raw: unknown) => {
      const parsed = actorPortRequestSchema.safeParse(raw);
      if (!parsed.success || !consumeActorNonce(parsed.data.request.authorization.nonce)) return;
      const { requestId, request } = parsed.data;
      const { authorization, showOnPagePointer, ...action } = request;
      const controller = new AbortController();
      activeActions.add(controller);
      void (async () => {
        const value = await actWithPresence(action as ActRequest, {
          consequentialCapability: authorization.consequentialCapability !== undefined,
          ...(authorization.reviewed ? { reviewed: authorization.reviewed } : {}),
          signal: controller.signal,
        }, showOnPagePointer).catch(() => ({
          ok: false as const,
          error: 'internal-error' as const,
          message: 'The page action could not be completed.',
        }));
        activeActions.delete(controller);
        if (controller.signal.aborted || !connected) return;
        const response = actorPortResponseSchema.parse({ type: 'motion:act-result', requestId, result: value });
        port.postMessage(response);
        try { port.disconnect(); } catch { /* already disconnected */ }
      })();
    });
  });
}
