import { beforeEach, describe, expect, it, vi } from 'vitest';
import { agentSessionSchema } from '@/core/session';
import { deleteDatabase, openDatabase } from '@/core/storage/db';
import { sessionRepository } from '@/core/storage/repositories';
import { workflowSchema, type StepContext } from '@/core/workflows';
import { ChromeTabs } from '@/platform/tabs';
import { buildCapabilities } from './capabilities';
import { closeSessionWorkspace, onTabRemoved, onTabUpdated } from './workspaceEvents';

/**
 * Chrome reports a tab's first address whenever it likes, which can be before
 * Motion has written down that the tab is its own. These run the real tab
 * capability against a synthetic Chrome and deliver the event at each point.
 */
const NOW = '2026-03-02T12:00:00.000Z';
const LMS = 'https://mylearningspace.wlu.ca';
const PAGES = [11, 12].map((folder) => `${LMS}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=1&db=${folder}`);
const SIGN_IN = `${LMS}/d2l/login`;

let store: Record<string, unknown>;
let open: Map<number, { url: string; groupId: number }>;
/** Runs after Chrome has been asked for something, before Motion hears back. */
let after: Partial<Record<'create' | 'group', () => Promise<void> | void>>;
/** Events under way. Chrome does not wait for the handler before it answers, and neither does this. */
let events: Promise<void>[];

const report = (id: number, url: string) => {
  open.get(id)!.url = url;
  return onTabUpdated(id, { status: 'loading', url }, { id, url, groupId: open.get(id)!.groupId } as chrome.tabs.Tab);
};

beforeEach(async () => {
  await deleteDatabase('motion');
  store = {};
  open = new Map();
  after = {};
  events = [];
  let nextTab = 7;
  const asTab = (id: number) => ({ id, windowId: 1, ...open.get(id)! });
  vi.stubGlobal('chrome', {
    runtime: { id: 'extension-id' },
    storage: { session: {
      get: async (key: string | null) => structuredClone(key === null ? store : { [key]: store[key] }),
      set: async (values: Record<string, unknown>) => { Object.assign(store, structuredClone(values)); },
      remove: async (key: string) => { delete store[key]; },
    } },
    tabs: {
      create: async ({ url }: { url: string }) => {
        const id = nextTab++;
        open.set(id, { url, groupId: -1 });
        void after.create?.();
        return asTab(id);
      },
      get: async (id: number) => { if (!open.has(id)) throw new Error('No tab with id'); return asTab(id); },
      query: async ({ groupId }: { groupId?: number }) => [...open.keys()].map(asTab).filter((tab) => groupId === undefined || tab.groupId === groupId),
      group: async ({ tabIds }: { tabIds: number[] }) => {
        for (const id of tabIds) open.get(id)!.groupId = 100;
        await after.group?.();
        return 100;
      },
      remove: async (ids: number[]) => { ids.forEach((id) => open.delete(id)); },
    },
    tabGroups: { query: async () => [], update: async () => undefined, get: async () => ({ id: 100 }) },
  });
  const db = await openDatabase();
  await sessionRepository(db).put(agentSessionSchema.parse({
    id: 'session-1', title: 'CP363 · A2', goal: 'Work on Assignment 2', courseId: null, taskId: null, createdAt: NOW, updatedAt: NOW,
    workspace: { groupId: null, groupTitle: '', sessionKey: null, ownedTabIds: [], adoptedTabIds: [], releasedTabIds: [] },
  }));
  db.close();
});

async function stored() {
  const db = await openDatabase();
  const session = await sessionRepository(db).get('session-1');
  db.close();
  return session!;
}

function openPages(urls = PAGES) {
  const workflow = workflowSchema.parse({
    id: 'wf-1', definitionId: 'agent-turn', definitionVersion: 1, title: 'Motion', params: { sessionId: 'session-1' },
    steps: [{ id: 'open', title: 'Open', action: 'open-tab', risk: 'low', input: { urls } }], createdAt: NOW, updatedAt: NOW,
  });
  const context: StepContext = { workflow, step: workflow.steps[0]!, intentKey: 'wf-1:open:1', now: new Date(NOW), stillCurrent: async () => true };
  return buildCapabilities(new ChromeTabs()).find((item) => item.action === 'open-tab')!.execute(context);
}

describe('a tab that goes elsewhere before the session records it', () => {
  it.each<[string, () => void]>([
    ['while the next tab is opening', () => { after.create = () => { if (open.size === 2) events.push(report(7, SIGN_IN)); }; }],
    ['while the tabs are being grouped', () => { after.group = () => report(7, SIGN_IN); }],
    ['before Chrome has answered with its id', () => { after.create = () => { if (open.size === 1) events.push(report(7, SIGN_IN)); }; }],
  ])('is the student\u2019s when it is redirected %s', async (_when, arrange) => {
    arrange();
    await expect(openPages()).resolves.toMatchObject({ kind: 'done' });
    await Promise.all(events);
    const session = await stored();
    expect(session.workspace).toMatchObject({ ownedTabIds: [8], adoptedTabIds: [7] });
    expect(session.activity.at(-1)?.summary).toMatch(/not the page Motion asked for/);

    await closeSessionWorkspace(session, new ChromeTabs());
    expect([...open.keys()]).toEqual([7]);
  });

  it('is the student\u2019s when they follow a link in it first', async () => {
    after.group = async () => {
      await report(7, open.get(7)!.url);
      await report(7, `${LMS}/d2l/home/1`);
    };
    await openPages();
    const session = await stored();
    expect(session.workspace).toMatchObject({ ownedTabIds: [8], adoptedTabIds: [7] });
    expect(session.activity.at(-1)?.summary).toMatch(/Student navigated/);
  });

  it('stays Motion\u2019s when it arrives where it was sent', async () => {
    after.group = () => report(7, open.get(7)!.url);
    await openPages();
    expect((await stored()).workspace).toMatchObject({ ownedTabIds: [7, 8], adoptedTabIds: [] });
  });

  it('is not closed on the word of a session that has not caught up', async () => {
    await openPages();
    const before = await stored();
    await report(7, SIGN_IN);
    await closeSessionWorkspace(before, new ChromeTabs());
    expect([...open.keys()]).toEqual([7]);
  });

  it('is not among the tabs an unfinished step may close', async () => {
    after.group = () => report(7, SIGN_IN);
    await openPages();
    expect(await new ChromeTabs().tabsOpenedBy('wf-1:')).toEqual([8]);
  });

  it('leaves nothing behind once it is closed', async () => {
    await openPages();
    await report(7, SIGN_IN);
    await onTabRemoved(7);
    expect(Object.keys(store).filter((key) => key.endsWith(':7'))).toEqual([]);
  });
});
