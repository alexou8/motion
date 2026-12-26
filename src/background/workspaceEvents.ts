import { appendActivity, releaseTab, type AgentSession } from '@/core/session';
import { openDatabase } from '@/core/storage/db';
import { sessionRepository, updateSession } from '@/core/storage/repositories';
import { ChromeTabs, consumeOwnLoad, forgetNavigation, forgetTab, type Departure, type LiveTab, type TabsCapability } from '@/platform/tabs';

const TAB_GROUP_ID_NONE = -1;

function now(): string {
  return new Date().toISOString();
}

async function sessions(): Promise<{ db: IDBDatabase; records: AgentSession[] }> {
  const db = await openDatabase();
  const result = await sessionRepository(db).all();
  return { db, records: result.records };
}

async function persistChanged(
  db: IDBDatabase,
  ids: string[],
  mutate: (session: AgentSession) => AgentSession | null,
): Promise<void> {
  for (const id of ids) await updateSession(db, id, (session) => mutate(session));
  db.close();
}

function isTracked(session: AgentSession, tabId: number): boolean {
  return session.workspace.ownedTabIds.includes(tabId) || session.workspace.adoptedTabIds.includes(tabId);
}

function isTerminal(session: AgentSession): boolean {
  return session.status === 'completed' || session.status === 'archived';
}

function isOutOfGroup(session: AgentSession, tab: chrome.tabs.Tab, changeInfo: chrome.tabs.TabChangeInfo): boolean {
  if (changeInfo.groupId === undefined || session.workspace.groupId === null) return false;
  const groupId = tab.groupId === undefined ? TAB_GROUP_ID_NONE : tab.groupId;
  return groupId !== session.workspace.groupId;
}

/**
 * Tab and group ids are scoped to one browser session, and Chrome reuses low
 * tab ids after a restart. A workspace recorded under another session key is
 * re-keyed with no ids at all before new tabs are merged in, so an unrelated
 * student tab that inherited an old id is never counted as Motion's. Kept here
 * rather than in sessions.ts because capabilities.ts needs it and sessions.ts
 * imports the workflow engine, which imports capabilities.ts.
 */
export function workspaceForBrowserSession(
  workspace: AgentSession['workspace'],
  sessionKey: string,
): AgentSession['workspace'] {
  if (workspace.sessionKey === sessionKey) return workspace;
  return { ...workspace, sessionKey, groupId: null, ownedTabIds: [], adoptedTabIds: [], releasedTabIds: [] };
}

/**
 * The stored group id when it is still usable, otherwise null so the caller
 * creates a fresh group. Chrome deletes a group when its last tab closes, and
 * grouping into a deleted id throws "No group with id".
 */
export async function liveWorkspaceGroupId(
  workspace: AgentSession['workspace'],
  sessionKey: string,
  tabs: TabsCapability,
): Promise<number | null> {
  if (workspace.groupId === null || workspace.sessionKey !== sessionKey) return null;
  return (await tabs.groupExists(workspace.groupId)) ? workspace.groupId : null;
}

/**
 * Hands a tab Motion opened over to the student, and says why. One the student
 * moved on themselves stays in the workspace as theirs. One that ended up where
 * nobody asked it to go leaves the workspace: Motion can no longer read it or
 * act in it, unless the student adds it back.
 */
export function giveTabToStudent(session: AgentSession, tabId: number, cause: Departure, timestamp: string): AgentSession {
  const workspace = session.workspace;
  if (!workspace.ownedTabIds.includes(tabId)) return session;
  if (cause === 'elsewhere')
    return releaseTab(session, tabId, `Tab ${tabId} opened a page that is not the page Motion asked for. Motion will leave it open and no longer control it. Add the tab again if you want Motion to use it.`, timestamp);
  const converted: AgentSession = {
    ...session,
    workspace: {
      ...workspace,
      ownedTabIds: workspace.ownedTabIds.filter((id) => id !== tabId),
      adoptedTabIds: workspace.adoptedTabIds.includes(tabId)
        ? workspace.adoptedTabIds
        : [...workspace.adoptedTabIds, tabId],
    },
    updatedAt: timestamp,
  };
  return appendActivity(
    converted,
    {
      id: `navigate-${tabId}-${timestamp}`,
      kind: 'user-override',
      summary: `Student navigated tab ${tabId}. It is their tab now, so Motion will not close it or send it to another page.`,
    },
    timestamp,
  );
}

/** Releases a closed tab from every session that recorded it. */
export async function onTabRemoved(tabId: number): Promise<void> {
  await forgetTab(tabId);
  const { db, records } = await sessions();
  const timestamp = now();
  await persistChanged(
    db,
    records.filter((session) => isTracked(session, tabId) && !isTerminal(session)).map((session) => session.id),
    (session) => isTerminal(session) ? null : releaseTab(session, tabId, `Student closed tab ${tabId}.`, timestamp),
  );
}

/** Applies student moves and navigations to durable workspace ownership. */
export async function onTabUpdated(
  tabId: number,
  changeInfo: chrome.tabs.TabChangeInfo,
  tab: chrome.tabs.Tab,
): Promise<void> {
  const navigated = changeInfo.url !== undefined;
  const cause = changeInfo.url === undefined ? null : await consumeOwnLoad(tabId, changeInfo.url);
  if (!navigated && changeInfo.status === 'complete' && !tab.pendingUrl) await forgetNavigation(tabId);
  if (changeInfo.groupId === undefined && !navigated) return;

  const { db, records } = await sessions();
  const timestamp = now();
  await persistChanged(
    db,
    records.filter((session) => isTracked(session, tabId) && !isTerminal(session)).map((session) => session.id),
    (session) => {
      if (isTerminal(session) || !isTracked(session, tabId)) return null;
      if (isOutOfGroup(session, tab, changeInfo)) {
        return releaseTab(session, tabId, `Student moved tab ${tabId} out of the Motion workspace.`, timestamp);
      }
      if (cause !== null && cause !== 'motion' && session.workspace.ownedTabIds.includes(tabId))
        return giveTabToStudent(session, tabId, cause, timestamp);
      return null;
    },
  );
}

/**
 * Closes those of Motion's tabs that are still Motion's, and returns them. Each
 * is looked at right before it is closed, not all of them first, because the
 * student can take one over meanwhile. What Chrome has not reported yet, or
 * reports between the look and the close, cannot be seen.
 */
export async function closeOwnTabs(tabIds: readonly number[], groupId: number | null, tabs: TabsCapability): Promise<number[]> {
  const closed: number[] = [];
  for (const tabId of tabIds) {
    const tab: LiveTab | null = await tabs.get(tabId);
    // A moved tab is student-controlled even if its event has not reached the
    // worker yet; never close it based on stale durable ownership.
    if (!tab || (groupId !== null && tab.groupId !== groupId) || (await tabs.departure(tabId)) !== null) continue;
    await tabs.close([tabId]);
    closed.push(tabId);
  }
  return closed;
}

/** Closes only live, owned tabs from the current browser session. */
export async function closeSessionWorkspace(
  session: AgentSession,
  tabs: TabsCapability = new ChromeTabs(),
): Promise<void> {
  const currentSessionKey = await tabs.sessionKey();
  if (session.workspace.sessionKey !== currentSessionKey) return;

  const adopted = new Set(session.workspace.adoptedTabIds);
  const released = new Set(session.workspace.releasedTabIds);
  const candidates = session.workspace.ownedTabIds.filter(
    (tabId) => !adopted.has(tabId) && !released.has(tabId),
  );
  await closeOwnTabs(candidates, session.workspace.groupId, tabs);
}
