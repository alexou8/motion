import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { agentSessionSchema } from '@/core/session';
import { deleteDatabase, openDatabase } from '@/core/storage/db';
import { sessionRepository } from '@/core/storage/repositories';
import { FakeTabs } from '@/test/fakeTabs';
import { NAVIGATION_MARKERS_KEY } from '@/platform/tabs';
import { closeSessionWorkspace, onTabRemoved, onTabUpdated } from './workspaceEvents';

const NOW = '2026-03-02T12:00:00.000Z';
let sessionStore: Record<string, unknown>;

function makeSession(overrides: Partial<Parameters<typeof agentSessionSchema.parse>[0]> = {}) {
  return agentSessionSchema.parse({
    id: 'session-1',
    title: 'CP363 · Assignment 2',
    goal: 'Work on Assignment 2',
    courseId: 'course-1',
    taskId: 'task-1',
    createdAt: NOW,
    updatedAt: NOW,
    workspace: {
      groupId: 100,
      groupTitle: 'Motion · CP363 · Assignment 2',
      sessionKey: 'session-1',
      ownedTabIds: [],
      adoptedTabIds: [],
      releasedTabIds: [],
    },
    ...overrides,
  });
}

async function putSession(session: ReturnType<typeof makeSession>) {
  const db = await openDatabase();
  await sessionRepository(db).put(session);
  db.close();
}

async function getSession() {
  const db = await openDatabase();
  const found = await sessionRepository(db).get('session-1');
  db.close();
  return found;
}

beforeEach(async () => {
  await deleteDatabase('motion');
  sessionStore = {};
  vi.stubGlobal('chrome', {
    runtime: { id: 'extension-id' },
    storage: {
      session: {
        get: vi.fn(async (key: string) => ({ [key]: sessionStore[key] })),
        set: vi.fn(async (values: Record<string, unknown>) => Object.assign(sessionStore, values)),
        remove: vi.fn(async (key: string) => { delete sessionStore[key]; }),
      },
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('workspace ownership events', () => {
  it('releases a user-closed tab so a later reconciliation cannot re-add it', async () => {
    await putSession(makeSession({ workspace: {
      groupId: 100,
      groupTitle: 'Motion · CP363 · Assignment 2',
      sessionKey: 'session-1',
      ownedTabIds: [7],
      adoptedTabIds: [],
      releasedTabIds: [],
    } }));

    await onTabRemoved(7);
    const updated = await getSession();
    expect(updated?.workspace.ownedTabIds).not.toContain(7);
    expect(updated?.workspace.releasedTabIds).toContain(7);
    expect(updated?.activity.at(-1)?.kind).toBe('user-override');
  });

  it('releases a tab moved out of Motion’s group', async () => {
    await putSession(makeSession({ workspace: {
      groupId: 100,
      groupTitle: 'Motion · CP363 · Assignment 2',
      sessionKey: 'session-1',
      ownedTabIds: [7],
      adoptedTabIds: [],
      releasedTabIds: [],
    } }));

    await onTabUpdated(7, { groupId: -1 }, { id: 7, groupId: -1 } as chrome.tabs.Tab);
    const updated = await getSession();
    expect(updated?.workspace.ownedTabIds).not.toContain(7);
    expect(updated?.workspace.releasedTabIds).toContain(7);
  });

  it('converts a user-navigated owned tab to adopted and never closes it', async () => {
    await putSession(makeSession({ workspace: {
      groupId: 100,
      groupTitle: 'Motion · CP363 · Assignment 2',
      sessionKey: 'session-1',
      ownedTabIds: [7],
      adoptedTabIds: [],
      releasedTabIds: [],
    } }));

    await onTabUpdated(7, { url: 'https://mylearningspace.wlu.ca/student-page' }, {
      id: 7,
      groupId: 100,
      url: 'https://mylearningspace.wlu.ca/student-page',
    } as chrome.tabs.Tab);
    const updated = await getSession();
    expect(updated?.workspace.ownedTabIds).not.toContain(7);
    expect(updated?.workspace.adoptedTabIds).toContain(7);
    expect(updated?.activity.at(-1)?.kind).toBe('user-override');

    const tabs = new FakeTabs();
    tabs.currentSession = 'session-1';
    tabs.groups.set(100, 'Motion · CP363 · Assignment 2');
    tabs.tabs.set(7, { url: 'https://mylearningspace.wlu.ca/student-page', groupId: 100, operationId: null });
    await closeSessionWorkspace(updated!, tabs);
    expect(tabs.tabs.has(7)).toBe(true);
  });

  it('does not convert Motion navigation into a user override', async () => {
    await putSession(makeSession({ workspace: {
      groupId: 100,
      groupTitle: 'Motion · CP363 · Assignment 2',
      sessionKey: 'session-1',
      ownedTabIds: [7],
      adoptedTabIds: [],
      releasedTabIds: [],
    } }));
    sessionStore[NAVIGATION_MARKERS_KEY] = { '7': { marker: 'motion-nav-1', url: 'https://mylearningspace.wlu.ca/motion-page', askedAt: Date.now() } };

    await onTabUpdated(7, { url: 'https://mylearningspace.wlu.ca/motion-page' }, {
      id: 7,
      groupId: 100,
      url: 'https://mylearningspace.wlu.ca/motion-page',
    } as chrome.tabs.Tab);
    const updated = await getSession();
    expect(updated?.workspace.ownedTabIds).toContain(7);
    expect(updated?.workspace.adoptedTabIds).not.toContain(7);
    expect(sessionStore[NAVIGATION_MARKERS_KEY]).toEqual({});
  });

  describe('a navigation Motion asked for', () => {
    const LMS = 'https://mylearningspace.wlu.ca';
    const ASKED = `${LMS}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=1&db=11`;
    const event = (changeInfo: chrome.tabs.TabChangeInfo, tab: Partial<chrome.tabs.Tab> = {}) =>
      onTabUpdated(7, changeInfo, { id: 7, groupId: 100, ...tab } as chrome.tabs.Tab);
    beforeEach(async () => {
      await putSession(makeSession({ workspace: {
        groupId: 100, groupTitle: 'Motion · CP363 · Assignment 2', sessionKey: 'session-1',
        ownedTabIds: [7], adoptedTabIds: [], releasedTabIds: [],
      } }));
      sessionStore[NAVIGATION_MARKERS_KEY] = { '7': { marker: 'motion-nav-1', url: ASKED, askedAt: Date.now() } };
    });

    it('keeps the tab when Brightspace writes the address of that item another way', async () => {
      await event({ status: 'loading', url: `${LMS}/d2l/lms/dropbox/user/folder_submit_files.d2l?folderId=11&ou=1&isprv=0` });
      expect((await getSession())?.workspace.ownedTabIds).toEqual([7]);
    });

    it.each([
      ['another item', `${LMS}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=1&db=12`],
      ['another site', 'https://news.example/'],
    ])('lets go of the tab when it lands on %s, and records why', async (_what, url) => {
      await event({ status: 'loading', url });
      const session = await getSession();
      expect(session?.workspace).toMatchObject({ ownedTabIds: [], adoptedTabIds: [], releasedTabIds: [7] });
      expect(session?.activity.at(-1)?.summary).toMatch(/not the page Motion asked for.*Motion will leave it open/);
      expect(sessionStore[NAVIGATION_MARKERS_KEY]).toEqual({});
    });

    it('does not call a later visit to the same address its own when the navigation went nowhere', async () => {
      // The tab was already there: it loads again without a new address.
      await event({ status: 'loading' });
      await event({ status: 'complete' });
      expect(sessionStore[NAVIGATION_MARKERS_KEY]).toEqual({});
      await event({ status: 'loading', url: ASKED });
      expect((await getSession())?.workspace).toMatchObject({ ownedTabIds: [], adoptedTabIds: [7] });
    });

    it('does not call a visit its own long after a download, which Chrome never reports', async () => {
      sessionStore[NAVIGATION_MARKERS_KEY] = { '7': { marker: 'motion-nav-1', url: ASKED, askedAt: Date.now() - 3 * 60_000 } };
      await event({ status: 'loading', url: ASKED });
      expect((await getSession())?.workspace).toMatchObject({ ownedTabIds: [], adoptedTabIds: [7] });
    });

    it('waits while the tab is still on its way', async () => {
      // The page before it can finish after Motion has asked for the next one.
      await event({ status: 'complete' }, { pendingUrl: ASKED });
      await event({ status: 'loading', url: ASKED });
      expect((await getSession())?.workspace.ownedTabIds).toEqual([7]);
    });
  });

  it('does not take the first load of a tab Motion opened for the student navigating', async () => {
    await putSession(makeSession({ workspace: {
      groupId: 100, groupTitle: 'Motion · CP363 · Assignment 2', sessionKey: 'session-1',
      ownedTabIds: [7], adoptedTabIds: [], releasedTabIds: [],
    } }));
    sessionStore['motion:op:step-1'] = 7;
    sessionStore['motion:opening:7'] = 'https://mylearningspace.wlu.ca/page?motion_op=step-1';
    const load = (url: string) => onTabUpdated(7, { url }, { id: 7, groupId: 100, url } as chrome.tabs.Tab);

    await load('https://mylearningspace.wlu.ca/page?motion_op=step-1');
    expect((await getSession())?.workspace).toMatchObject({ ownedTabIds: [7], adoptedTabIds: [] });

    // A marker for some other tab proves nothing about this one.
    sessionStore['motion:op:step-2'] = 8;
    await load('https://mylearningspace.wlu.ca/page?motion_op=step-2');
    expect((await getSession())?.workspace).toMatchObject({ ownedTabIds: [], adoptedTabIds: [7] });
  });

  it.each([
    ['a later link that carries the marker along', ['https://mylearningspace.wlu.ca/page?motion_op=step-1', 'https://mylearningspace.wlu.ca/next?motion_op=step-1'], 'student'],
    ['the same address again', ['https://mylearningspace.wlu.ca/page?motion_op=step-1', 'https://mylearningspace.wlu.ca/page?motion_op=step-1'], 'student'],
    ['somewhere Motion did not send it', ['https://mylearningspace.wlu.ca/elsewhere?motion_op=step-1'], 'elsewhere'],
    ['another item at the same path', ['https://mylearningspace.wlu.ca/page?motion_op=step-1&db=12'], 'elsewhere'],
  ])('gives the tab to the student for %s', async (_case, urls, cause) => {
    await putSession(makeSession({ workspace: {
      groupId: 100, groupTitle: 'Motion · CP363 · Assignment 2', sessionKey: 'session-1',
      ownedTabIds: [7], adoptedTabIds: [], releasedTabIds: [],
    } }));
    sessionStore['motion:op:step-1'] = 7;
    sessionStore['motion:opening:7'] = 'https://mylearningspace.wlu.ca/page?motion_op=step-1';
    for (const url of urls) await onTabUpdated(7, { url }, { id: 7, groupId: 100, url } as chrome.tabs.Tab);
    // One the student moved on stays in the workspace as theirs; one that was redirected leaves it.
    expect((await getSession())?.workspace).toMatchObject(cause === 'student'
      ? { ownedTabIds: [], adoptedTabIds: [7], releasedTabIds: [] }
      : { ownedTabIds: [], adoptedTabIds: [], releasedTabIds: [7] });
  });

  it('keeps one item\u2019s opening apart from another\u2019s, however the address is written', async () => {
    const folder = (query: string) => `https://mylearningspace.wlu.ca/d2l/lms/dropbox/user/folder_submit_files.d2l?${query}&motion_op=step-1`;
    for (const [query, kept] of [['ou=1&db=12', false], ['folderId=11&ou=1&isprv=0', true]] as const) {
      await putSession(makeSession({ workspace: {
        groupId: 100, groupTitle: 'Motion · CP363 · Assignment 2', sessionKey: 'session-1',
        ownedTabIds: [7], adoptedTabIds: [], releasedTabIds: [],
      } }));
      sessionStore['motion:opening:7'] = folder('ou=1&db=11');
      const url = folder(query);
      await onTabUpdated(7, { url }, { id: 7, groupId: 100, url } as chrome.tabs.Tab);
      expect((await getSession())?.workspace.ownedTabIds).toEqual(kept ? [7] : []);
    }
  });

  it('uses the opening up once when two loads are reported at the same time', async () => {
    await putSession(makeSession({ workspace: {
      groupId: 100, groupTitle: 'Motion · CP363 · Assignment 2', sessionKey: 'session-1',
      ownedTabIds: [7], adoptedTabIds: [], releasedTabIds: [],
    } }));
    const opened = 'https://mylearningspace.wlu.ca/page?motion_op=step-1';
    sessionStore['motion:opening:7'] = opened;
    const load = (url: string) => onTabUpdated(7, { url }, { id: 7, groupId: 100, url } as chrome.tabs.Tab);
    await Promise.all([load(opened), load(opened)]);
    expect((await getSession())?.workspace).toMatchObject({ ownedTabIds: [], adoptedTabIds: [7] });
  });

  it('closes only same-session owned tabs and leaves adopted tabs', async () => {
    const tabs = new FakeTabs();
    tabs.currentSession = 'session-1';
    tabs.groups.set(100, 'Motion · CP363 · Assignment 2');
    tabs.tabs.set(7, { url: 'https://mylearningspace.wlu.ca/a', groupId: 100, operationId: 'owned' });
    tabs.tabs.set(8, { url: 'https://mylearningspace.wlu.ca/student', groupId: 100, operationId: null });
    tabs.tabs.set(9, { url: 'https://mylearningspace.wlu.ca/released', groupId: 100, operationId: 'released' });
    const session = makeSession({ workspace: {
      groupId: 100,
      groupTitle: 'Motion · CP363 · Assignment 2',
      sessionKey: 'session-1',
      ownedTabIds: [7, 9],
      adoptedTabIds: [8],
      releasedTabIds: [9],
    } });

    await closeSessionWorkspace(session, tabs);
    expect(tabs.tabs.has(7)).toBe(false);
    expect(tabs.tabs.has(8)).toBe(true);
    expect(tabs.tabs.has(9)).toBe(true);
  });
});
