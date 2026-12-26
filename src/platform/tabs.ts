import { z } from 'zod';
import { resolveAdapter, samePage } from '@/core/adapters';
import { withLock } from './locks';

/**
 * Tab and tab-group capabilities.
 *
 * These are semantic operations ("open this course resource in Motion's group
 * for the assignment"), not thin wrappers over `chrome.tabs`. Keeping the
 * boundary semantic means URL validation, group reconciliation and ownership
 * rules live in one place instead of leaking into every workflow.
 */

/** Tabs Motion opened carry this so they are identifiable after a restart. */
const MOTION_MARKER = 'motion_op';

/**
 * Session-storage keys. Session storage survives a worker restart and is
 * cleared when the browser restarts — exactly the lifetime of a tab id, which
 * is why tab ids are recorded there and nowhere longer-lived.
 */
const BROWSER_SESSION_KEY = 'motion:browser-session';
const OPERATION_KEY_PREFIX = 'motion:op:';
const ADOPTED_KEY_PREFIX = 'motion:adopted:';
export const NAVIGATION_MARKERS_KEY = 'motion.navMarkers';
/**
 * What became of a tab Motion opened: the address it was sent to until its
 * first load, then `ARRIVED`, then who took it over. It is kept apart from the
 * session's own list because Chrome can report a load before the session has
 * the tab, and a tab that left Motion by then must not be claimed afterwards.
 */
const OPENING_KEY_PREFIX = 'motion:opening:';
const ARRIVED = 'arrived';
export type Departure = Exclude<LoadCause, 'motion'>;
const asDeparture = (opening: unknown): Departure | null => (opening === 'elsewhere' || opening === 'student' ? opening : null);

/** An adoption recorded before its grouping, settled with the group id after. */
export const adoptionRecordSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('pending'), title: z.string() }),
  z.object({ state: z.literal('adopted'), groupId: z.number().int() }),
]);
export type AdoptionRecord = z.infer<typeof adoptionRecordSchema>;

/** `chrome.tabGroups.TAB_GROUP_ID_NONE`, spelled out so tests need no tabGroups stub. */
const TAB_GROUP_ID_NONE = -1;

/** What Motion needs to know about a tab right now. `groupId` is null when ungrouped. */
export interface LiveTab {
  url: string;
  title: string;
  groupId: number | null;
  windowId?: number;
}

const operationKey = (operationId: string): string => `${OPERATION_KEY_PREFIX}${operationId}`;

/** Session record for an operation whose tab is being created right now. */
const PENDING = 'pending';

export interface OpenedTab {
  tabId: number;
  url: string;
  /** The operation that opened it, recoverable from the URL after a restart. */
  operationId: string;
}

export interface TabGroupPlan {
  /** e.g. "Motion · CP363 · Assignment 2" */
  title: string;
  color: chrome.tabGroups.ColorEnum;
  windowId?: number;
}

export interface SessionGroupPlan {
  title: string;
  color: chrome.tabGroups.ColorEnum;
}

/**
 * Only https URLs on hosts Motion has permission for are ever opened. A URL
 * extracted from a page is attacker-influenced: `javascript:` and `data:` must
 * never reach `tabs.create`.
 */
export function isOpenableUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Stamps an operation id on a URL so the tab it opens stays identifiable. */
export function markUrl(url: string, operationId: string): string {
  const parsed = new URL(url);
  parsed.searchParams.set(MOTION_MARKER, operationId);
  return parsed.toString();
}

export function operationIdOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).searchParams.get(MOTION_MARKER);
  } catch {
    return null;
  }
}

/** The page Motion asked for, by the course and item it names rather than the path they share. */
function isWhereMotionSentIt(url: string, expected: string): boolean {
  if (operationIdOf(url) !== operationIdOf(expected)) return false;
  if (samePage(url, expected)) return true;
  // An address no adapter knows has no identity to compare, so it must match whole.
  return resolveAdapter(url) === null && url === expected;
}

/** Tab events overlap, so a marker is read and used up under one lock. */
const MARKER_LOCK = 'motion:tab-markers';

/** A navigation Motion has asked Chrome for: which step asked, for what address, and when. */
const navigationSchema = z.object({ marker: z.string(), url: z.string(), askedAt: z.number() });
/** Chrome reports nothing at all for a download or an empty answer, so a record also runs out. */
const NAVIGATION_LASTS_MS = 2 * 60_000;
type Navigation = z.infer<typeof navigationSchema>;

/**
 * Who caused a load: Motion, someone other than Motion, or a request of
 * Motion's that ended on another page. The last cannot be told apart from the
 * student getting there first, because the extension has no permission that
 * reports redirects, so the tab is theirs either way and only the wording differs.
 */
export type LoadCause = 'motion' | 'elsewhere' | 'student';

/**
 * Settles who caused this load, which uses up the record that Motion asked for one.
 *
 * An opened tab's marker counts once: for the first address it loads, when that
 * is where Motion sent it. The marker in the address proves nothing afterwards,
 * because a link the student follows can carry it along. The operation record
 * stays, for finding the tab again after a worker restart.
 */
export async function consumeOwnLoad(tabId: number, url: string): Promise<LoadCause> {
  return withLock(MARKER_LOCK, async () => {
    const key = `${OPENING_KEY_PREFIX}${tabId}`;
    const opening = (await chrome.storage.session.get(key))[key];
    const expected = opening === ARRIVED || asDeparture(opening) ? undefined : opening;
    const { [String(tabId)]: navigated, ...others } = await navigationMarkers();
    if (navigated !== undefined) await chrome.storage.session.set({ [NAVIGATION_MARKERS_KEY]: others });
    const asked = [expected, navigated?.url].filter((address) => typeof address === 'string');
    const cause = asked.length === 0 ? 'student' : asked.some((address) => isWhereMotionSentIt(url, address)) ? 'motion' : 'elsewhere';
    // Written before anyone looks for a session that has the tab, so whichever
    // of the two is recorded last finds the other.
    if (typeof opening === 'string' && !asDeparture(opening))
      await chrome.storage.session.set({ [key]: cause === 'motion' ? ARRIVED : cause });
    return cause;
  });
}

/** Forgets what is recorded for a tab that no longer exists. */
export async function forgetTab(tabId: number): Promise<void> {
  await withLock(MARKER_LOCK, () => chrome.storage.session.remove(`${OPENING_KEY_PREFIX}${tabId}`));
}

/**
 * Drops the record of a navigation that came to nothing: Chrome refused it, or
 * the tab finished loading at the address it was already at. Left behind, it
 * would claim the student's next visit to that address.
 */
export async function forgetNavigation(tabId: number, marker?: string): Promise<void> {
  await withLock(MARKER_LOCK, async () => {
    const { [String(tabId)]: navigated, ...others } = await navigationMarkers();
    if (navigated && (marker === undefined || navigated.marker === marker))
      await chrome.storage.session.set({ [NAVIGATION_MARKERS_KEY]: others });
  });
}

async function navigationMarkers(): Promise<Record<string, Navigation>> {
  const raw = (await chrome.storage.session.get(NAVIGATION_MARKERS_KEY))[NAVIGATION_MARKERS_KEY];
  if (typeof raw !== 'object' || raw === null) return {};
  return Object.fromEntries(Object.entries(raw).flatMap(([tabId, value]) => {
    const navigation = navigationSchema.safeParse(value);
    return navigation.success && Date.now() - navigation.data.askedAt < NAVIGATION_LASTS_MS ? [[tabId, navigation.data]] : [];
  }));
}

/**
 * Records a navigation and its address before asking Chrome to perform it. The
 * record is used up by the workspace event handler when the resulting URL event
 * arrives, so a student navigation is distinguishable from Motion's own.
 */
export async function navigateOwned(tabId: number, url: string, marker: string): Promise<chrome.tabs.Tab> {
  if (!isOpenableUrl(url)) {
    throw new Error(`Refusing to navigate to a non-https URL: ${url.slice(0, 40)}`);
  }

  await withLock(MARKER_LOCK, async () => {
    await chrome.storage.session.set({ [NAVIGATION_MARKERS_KEY]: { ...(await navigationMarkers()), [String(tabId)]: { marker, url, askedAt: Date.now() } } });
  });
  try {
    return await chrome.tabs.update(tabId, { url });
  } catch (error) {
    await forgetNavigation(tabId, marker);
    throw error;
  }
}

/** Ensures a titled Motion group using the platform tabs capability. */
export async function ensureSessionGroup(plan: SessionGroupPlan, tabIds: number[]): Promise<number> {
  return new ChromeTabs().ensureGroup(plan, tabIds);
}

export interface TabsCapability {
  findByOperation(operationId: string): Promise<OpenedTab | null>;
  open(url: string, operationId: string, windowId?: number): Promise<OpenedTab>;
  navigateOwned(tabId: number, url: string, marker: string): Promise<chrome.tabs.Tab>;
  ensureGroup(plan: TabGroupPlan, tabIds: number[]): Promise<number>;
  findGroup(plan: TabGroupPlan): Promise<number | null>;
  groupInto(existingGroupId: number | null, tabIds: number[], plan: TabGroupPlan): Promise<number>;
  groupExists(groupId: number): Promise<boolean>;
  /** Of `tabIds`, the ones that still exist and are still in `groupId`. */
  ownedTabsInGroup(groupId: number, tabIds: number[]): Promise<number[]>;
  /** Live tabs this browser session recorded opening under an operation id with this prefix, and still has. */
  tabsOpenedBy(operationPrefix: string): Promise<number[]>;
  /** Who took over a tab Motion opened, or null while it still shows what Motion asked for. */
  departure(tabId: number): Promise<Departure | null>;
  close(tabIds: number[]): Promise<void>;
  ungroup(tabIds: number[]): Promise<void>;
  /** The tab as it is now, or null when it no longer exists. */
  get(tabId: number): Promise<LiveTab | null>;
  /**
   * Records a student's tab that Motion grouped because the student asked.
   * Written as a title-bound pending record before grouping and with the group id after,
   * so a worker that dies in between still leaves evidence to ungroup by.
   */
  recordAdopted(tabId: number, record: AdoptionRecord): Promise<void>;
  forgetAdopted(tabId: number): Promise<void>;
  /** Adopted tabs in `groupId`, matching its settled id or pending title. */
  adoptedTabsInGroup(groupId: number, groupTitle: string): Promise<number[]>;
  /**
   * Identifies the current browser session. A tab id recorded under a
   * different key belongs to a session that has ended, and Chrome may already
   * have handed the same number to an unrelated tab.
   */
  sessionKey(): Promise<string>;
}

export class ChromeTabs implements TabsCapability {
  async navigateOwned(tabId: number, url: string, marker: string): Promise<chrome.tabs.Tab> {
    return navigateOwned(tabId, url, marker);
  }

  /**
   * Look for a tab this operation already opened. This is what makes opening a
   * tab idempotent across a service-worker restart.
   *
   * Only operations this browser session started are recognised. The session
   * record names the tab once it exists — which survives an LMS redirect that
   * drops the marker. Before that, it reads `PENDING`, and only then is the URL
   * marker trusted, to cover the moment between Chrome creating the tab and
   * Motion recording it. With no record at all, a tab carrying the marker was
   * restored by the browser from an earlier session: it is the student's now,
   * and adopting it would let Motion later close it.
   */
  async findByOperation(operationId: string): Promise<OpenedTab | null> {
    const key = operationKey(operationId);
    const recorded = (await chrome.storage.session.get(key))[key];
    if (typeof recorded === 'number') {
      const tab = await chrome.tabs.get(recorded).catch(() => undefined);
      if (tab?.id !== undefined) return { tabId: tab.id, url: tab.url ?? '', operationId };
    }
    if (recorded !== PENDING) return null;

    const tabs = await chrome.tabs.query({});
    for (const tab of tabs) {
      if (tab.id === undefined || !tab.url) continue;
      if (operationIdOf(tab.url) === operationId) {
        return { tabId: tab.id, url: tab.url, operationId };
      }
    }
    return null;
  }

  async open(url: string, operationId: string, windowId?: number): Promise<OpenedTab> {
    if (!isOpenableUrl(url)) {
      throw new Error(`Refusing to open a non-https URL: ${url.slice(0, 40)}`);
    }
    const existing = await this.findByOperation(operationId);
    if (existing) return existing;

    const marked = markUrl(url, operationId);
    // Written before the tab exists, so a crash mid-create leaves evidence
    // that this session started the operation (see findByOperation).
    await chrome.storage.session.set({ [operationKey(operationId)]: PENDING });
    // Held until the tab is recorded, so an early load waits to be judged.
    return withLock(MARKER_LOCK, async () => {
      const created = await chrome.tabs.create({
        url: marked,
        // Never steal focus: the student is reading something else.
        active: false,
        ...(windowId === undefined ? {} : { windowId }),
      });
      if (created.id === undefined) throw new Error('Chrome did not return a tab id');
      await chrome.storage.session.set({
        [operationKey(operationId)]: created.id,
        [`${OPENING_KEY_PREFIX}${created.id}`]: marked,
      });
      return { tabId: created.id, url: marked, operationId };
    });
  }

  /**
   * Create or reuse Motion's group for this work, then add the tabs to it.
   *
   * Group ids are session-scoped and a student may rename, move or ungroup at
   * will, so the group is located by title within the window and its actual
   * membership is reconciled before mutation. Tabs the student moved out are
   * left where the student put them.
   */
  async ensureGroup(plan: TabGroupPlan, tabIds: number[]): Promise<number> {
    if (tabIds.length === 0) throw new Error('No tabs to group');

    const existingGroups = await chrome.tabGroups.query({
      title: plan.title,
      ...(plan.windowId === undefined ? {} : { windowId: plan.windowId }),
    });
    const existing = existingGroups[0];

    if (existing) {
      const alreadyIn = await chrome.tabs.query({ groupId: existing.id });
      const present = new Set(alreadyIn.map((tab) => tab.id));
      const missing = tabIds.filter((id) => !present.has(id));
      if (missing.length > 0) {
        await chrome.tabs.group({ groupId: existing.id, tabIds: missing });
      }
      return existing.id;
    }

    const groupId = await chrome.tabs.group({ tabIds });
    await chrome.tabGroups.update(groupId, { title: plan.title, color: plan.color });
    return groupId;
  }

  async findGroup(plan: TabGroupPlan): Promise<number | null> {
    const existingGroups = await chrome.tabGroups.query({
      title: plan.title,
      ...(plan.windowId === undefined ? {} : { windowId: plan.windowId }),
    });
    return existingGroups[0]?.id ?? null;
  }

  async groupInto(existingGroupId: number | null, tabIds: number[], plan: TabGroupPlan): Promise<number> {
    if (tabIds.length === 0) throw new Error('No tabs to group');

    const groupId = await chrome.tabs.group(
      existingGroupId === null ? { tabIds } : { groupId: existingGroupId, tabIds },
    );
    if (existingGroupId === null) {
      await chrome.tabGroups.update(groupId, { title: plan.title, color: plan.color });
    }
    return groupId;
  }

  async groupExists(groupId: number): Promise<boolean> {
    try {
      await chrome.tabGroups.get(groupId);
      return true;
    } catch {
      return false;
    }
  }

  async ownedTabsInGroup(groupId: number, tabIds: number[]): Promise<number[]> {
    const wanted = new Set(tabIds);
    const tabs = await chrome.tabs.query({ groupId });
    return tabs.flatMap((tab) => (tab.id !== undefined && wanted.has(tab.id) ? [tab.id] : []));
  }

  /**
   * Session records only, deliberately not URL markers: Chrome restores tabs
   * with their URLs after a restart, so a marker can outlive the session that
   * set it and would claim tabs the student now considers their own.
   */
  async tabsOpenedBy(operationPrefix: string): Promise<number[]> {
    const records = await chrome.storage.session.get(null);
    const recorded = new Set<number>();
    for (const [key, value] of Object.entries(records)) {
      if (key.startsWith(operationKey(operationPrefix)) && typeof value === 'number' && !asDeparture(records[`${OPENING_KEY_PREFIX}${value}`])) {
        recorded.add(value);
      }
    }
    if (recorded.size === 0) return [];
    const live = await chrome.tabs.query({});
    return live.flatMap((tab) => (tab.id !== undefined && recorded.has(tab.id) ? [tab.id] : []));
  }

  async departure(tabId: number): Promise<Departure | null> {
    const key = `${OPENING_KEY_PREFIX}${tabId}`;
    return asDeparture((await chrome.storage.session.get(key))[key]);
  }

  async close(tabIds: number[]): Promise<void> {
    if (tabIds.length > 0) await chrome.tabs.remove(tabIds);
  }

  async ungroup(tabIds: number[]): Promise<void> {
    if (tabIds.length > 0) await chrome.tabs.ungroup(tabIds);
  }

  async get(tabId: number): Promise<LiveTab | null> {
    const tab = await chrome.tabs.get(tabId).catch(() => undefined);
    // `url` is empty until a new tab's first response; `pendingUrl` says where it is going.
    const url = tab?.url || tab?.pendingUrl;
    if (!tab || !url) return null;
    return {
      url,
      title: tab.title ?? '',
      groupId: tab.groupId === undefined || tab.groupId === TAB_GROUP_ID_NONE ? null : tab.groupId,
      ...(tab.windowId === undefined ? {} : { windowId: tab.windowId }),
    };
  }

  /**
   * Session storage matches tab-id lifetime, and adopted tabs are the
   * student's tabs: recording them separately from operation ownership keeps
   * workspace closing from ever treating adoption as permission to close.
   */
  async recordAdopted(tabId: number, record: AdoptionRecord): Promise<void> {
    const key = `${ADOPTED_KEY_PREFIX}${tabId}`;
    const existing = adoptionRecordSchema.safeParse((await chrome.storage.session.get(key))[key]);
    // A serialized retry must not replace the evidence from a click that
    // already grouped this tab while the retry was waiting for the lock.
    if (existing.success && existing.data.state === 'adopted') return;
    await chrome.storage.session.set({ [key]: record });
  }

  async forgetAdopted(tabId: number): Promise<void> {
    const key = `${ADOPTED_KEY_PREFIX}${tabId}`;
    const existing = adoptionRecordSchema.safeParse((await chrome.storage.session.get(key))[key]);
    if (existing.success && existing.data.state === 'adopted') return;
    await chrome.storage.session.remove(key);
  }

  /**
   * A pending record counts only for the workspace title it was created for:
   * that is the worker having died between grouping and recording. A pending
   * tab in another Motion workspace is left alone.
   */
  async adoptedTabsInGroup(groupId: number, groupTitle: string): Promise<number[]> {
    const records = await chrome.storage.session.get(null);
    const adopted = new Set(
      Object.entries(records)
        .flatMap(([key, value]) => {
          if (!key.startsWith(ADOPTED_KEY_PREFIX)) return [];
          const id = Number(key.slice(ADOPTED_KEY_PREFIX.length));
          const parsed = adoptionRecordSchema.safeParse(value);
          if (!Number.isInteger(id) || !parsed.success) return [];
          const record = parsed.data;
          return record.state === 'adopted'
            ? record.groupId === groupId ? [id] : []
            : record.title === groupTitle ? [id] : [];
        }),
    );
    if (adopted.size === 0) return [];
    const live = await chrome.tabs.query({ groupId });
    return live.flatMap((tab) => (tab.id !== undefined && adopted.has(tab.id) ? [tab.id] : []));
  }

  /**
   * Two first calls racing can each write a key; the loser's records then
   * read as another session's and own nothing. That fails safe — Motion
   * closes less, never more.
   */
  async sessionKey(): Promise<string> {
    const stored = (await chrome.storage.session.get(BROWSER_SESSION_KEY))[BROWSER_SESSION_KEY];
    if (typeof stored === 'string') return stored;
    const created = crypto.randomUUID();
    await chrome.storage.session.set({ [BROWSER_SESSION_KEY]: created });
    return created;
  }
}

/** Motion's tab groups are named so a student can tell whose they are. */
export function groupTitle(parts: (string | null | undefined)[]): string {
  const meaningful = parts.filter((part): part is string => Boolean(part && part.trim()));
  return ['Motion', ...meaningful].join(' · ');
}
