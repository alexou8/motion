import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AI_PREFERENCES } from '@/core/ai/preferences';
import { courseTaskSchema, type PageContent } from '@/core/domain';
import { courseLinkSchema } from '@/core/graph';
import { deleteDatabase, openDatabase } from '@/core/storage/db';
import { sessionRepository } from '@/core/storage/repositories';
import { Repository } from '@/core/storage/repository';
import { STORE } from '@/core/storage/schema';
import { InMemoryWorkflowStore } from '@/core/storage/workflowStore';
import { WorkflowEngine } from '@/core/workflows';
import { FakeTabs } from '@/test/fakeTabs';
import { buildCapabilities } from './capabilities';
import { agentTurn } from './definitions';
import { runFallbackPlan } from './modelTurn';

/** "Open everything I need" on a synthetic task: each course page opens once. */
const NOW = '2026-09-16T12:00:00.000Z';
const ORIGIN = 'https://school.brightspace.com';
const LAB = `${ORIGIN}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=363&db=101`;
const READING = `${ORIGIN}/d2l/le/content/363/viewContent/12/View`;

const provenance = (sourceUrl: string) => ({
  sourceUrl, pageTitle: 'Synthetic', platformId: 'd2l', pageType: 'assignment' as const, capturedAt: NOW, extractionVersion: 2,
});

async function seed(links: { relation: 'has-instructions' | 'has-reading'; url: string }[]) {
  const db = await openDatabase();
  await new Repository(db, STORE.tasks, courseTaskSchema).put(courseTaskSchema.parse({
    id: 'lab', courseId: 'd2l:363', title: 'Synthetic lab', kind: 'assignment', due: { iso: null, raw: '', zoneEvidence: 'none', timeAssumed: false, confidence: 'low' }, dueConflict: null, status: 'todo', provenance: provenance(LAB), createdAt: NOW, updatedAt: NOW,
  }));
  for (const [index, { relation, url }] of links.entries()) {
    await new Repository(db, STORE.courseLinks, courseLinkSchema).put(courseLinkSchema.parse({
      id: `link-${index}`, courseId: 'd2l:363', taskId: 'lab', from: { kind: 'task', id: 'lab' }, relation,
      to: { kind: 'page', url, title: 'Synthetic' }, confidence: 'high', provenance: provenance(LAB), userOverride: null,
    }));
  }
  await sessionRepository(db).put({
    id: 's', revision: 0, title: 'Synthetic lab', goal: 'Synthetic lab', courseId: 'd2l:363', taskId: 'lab',
    status: 'active', createdAt: NOW, updatedAt: NOW,
    workspace: { groupId: null, groupTitle: '', sessionKey: 'session-1', ownedTabIds: [], adoptedTabIds: [], releasedTabIds: [] },
    plan: { steps: [], currentStepId: null }, blockers: [], context: { sources: [] }, artifacts: [],
    agent: { providerId: 'openai', model: 'gpt-synthetic' }, conversation: [], activity: [], workflowIds: [], modelTurnGeneration: 0,
    pendingModelRequest: null,
  });
  db.close();
}

async function openEverything(tabs: FakeTabs) {
  let ids = 0;
  const askContent = async (tabId: number): Promise<PageContent | null> => {
    const url = tabs.tabs.get(tabId)?.url;
    return url === undefined ? null : {
      pageType: 'assignment', title: 'Synthetic lab', url, text: 'Include a diagram.', headings: [], links: [], resources: [],
      capturedAt: NOW, instructionBlocks: [{ text: 'You must include a diagram.', kind: 'list-item' }], warnings: [],
    };
  };
  await runFallbackPlan('s', 'Synthetic.', {
    tabs,
    createWorkflowEngine: async () => new WorkflowEngine({
      store: new InMemoryWorkflowStore(),
      approvals: { save: async () => undefined, get: async () => null },
      capabilities: buildCapabilities(tabs, { askContent }),
      definitions: [agentTurn],
      newId: () => `wf-${tabs.opened}-${(ids += 1)}`,
    }),
  });
  return [...tabs.tabs.values()].map((tab) => tab.url);
}

beforeEach(async () => {
  await deleteDatabase('motion');
  const session = new Map<string, unknown>();
  vi.stubGlobal('chrome', {
    storage: {
      session: {
        get: async (key: string) => ({ [key]: session.get(key) }),
        set: async (items: Record<string, unknown>) => { for (const [key, value] of Object.entries(items)) session.set(key, value); },
        remove: async () => undefined,
      },
      local: { get: async () => ({ 'motion.preferences': DEFAULT_AI_PREFERENCES }), set: async () => undefined },
    },
    alarms: { create: async () => undefined },
    permissions: { contains: async () => true },
  });
});

describe('opening everything for a task', () => {
  it('opens the assignment once, though three steps use it', async () => {
    await seed([{ relation: 'has-instructions', url: LAB }]);
    expect(await openEverything(new FakeTabs())).toEqual([LAB]);
  });

  it('knows one page under several addresses', async () => {
    await seed([
      { relation: 'has-instructions', url: `${LAB}&isprv=0&grpid=0` },
      { relation: 'has-instructions', url: `${LAB}#top` },
      { relation: 'has-reading', url: READING },
    ]);
    expect(await openEverything(new FakeTabs())).toEqual([LAB, READING]);
  });

  it('keeps two different assignments apart', async () => {
    const other = LAB.replace('db=101', 'db=202');
    await seed([{ relation: 'has-reading', url: other }]);
    expect(await openEverything(new FakeTabs())).toEqual([LAB, other]);
  });

  it('uses the tabs already in the workspace when asked again', async () => {
    await seed([{ relation: 'has-reading', url: READING }]);
    const tabs = new FakeTabs();
    await openEverything(tabs);
    await openEverything(tabs);
    expect(tabs.opened).toBe(2);
  });

  it('opens a page again after the student closed it', async () => {
    await seed([{ relation: 'has-reading', url: READING }]);
    const tabs = new FakeTabs();
    await openEverything(tabs);
    const closed = [...tabs.tabs].find(([, tab]) => tab.url === READING)![0];
    tabs.tabs.delete(closed);
    await openEverything(tabs);
    expect([...tabs.tabs.values()].map((tab) => tab.url).sort()).toEqual([LAB, READING].sort());
  });
});
