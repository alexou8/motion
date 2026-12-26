import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, buildSnapshot, reviewTarget } from '@/content/actor';
import { DEFAULT_AI_PREFERENCES } from '@/core/ai/preferences';
import { approvalRequestSchema, type ApprovalRequest } from '@/core/policy';
import { agentSessionSchema } from '@/core/session';
import { deleteDatabase, openDatabase } from '@/core/storage/db';
import { sessionRepository } from '@/core/storage/repositories';
import { Repository } from '@/core/storage/repository';
import { STORE } from '@/core/storage/schema';
import { IndexedDbWorkflowStore } from '@/core/storage/workflowStore';
import { WorkflowEngine } from '@/core/workflows';
import { FakeTabs } from '@/test/fakeTabs';
import { buildCapabilities } from './capabilities';
import { WORKFLOW_DEFINITIONS } from './definitions';
import { runModelTurn } from './modelTurn';

/**
 * A form button from the model's plan to the press: the page actor describes
 * it, the worker plans and asks, the student answers, the actor presses. The
 * page is synthetic and the provider is a stand-in.
 */
const NOW = '2026-03-02T12:00:00.000Z';
const URL_ = 'https://school.brightspace.com/d2l/le/content/363/home';
const TAB = 10;

let session: Record<string, unknown>;
let sent: string[];

beforeEach(async () => {
  await deleteDatabase('motion');
  vi.stubGlobal('location', new URL(URL_));
  sent = [];
  document.addEventListener('submit', onSubmit);
  session = {};
  vi.stubGlobal('chrome', {
    storage: {
      session: {
        get: async (key: string | string[] | null) => key === null ? session : Object.fromEntries([key].flat().map((name) => [name, session[name]])),
        set: async (values: Record<string, unknown>) => void Object.assign(session, values),
        remove: async (key: string) => void delete session[key],
      },
      local: { get: async () => ({ 'motion.preferences': { ...DEFAULT_AI_PREFERENCES, providerId: 'openai', cloudDisclosureAccepted: ['openai'] } }), set: async () => undefined },
    },
    alarms: { create: async () => undefined, clear: async () => true },
    permissions: { contains: async () => true },
  });
});
afterEach(() => {
  document.removeEventListener('submit', onSubmit);
  document.body.innerHTML = '';
  vi.unstubAllGlobals();
});

function onSubmit(event: Event) {
  event.preventDefault();
  sent.push((event.target as HTMLFormElement).id);
}

/** Shows a page, lets the model plan clicks on the named controls, and returns what the worker made of it. */
async function planClicks(html: string, labels: string[]) {
  document.body.innerHTML = html;
  const snapshot = buildSnapshot();
  session['motion.snapshots'] = { [TAB]: snapshot };
  const db = await openDatabase();
  await sessionRepository(db).put(agentSessionSchema.parse({
    id: 's1', title: 'Synthetic session', goal: 'Find the outline', createdAt: NOW, updatedAt: NOW,
    workspace: { sessionKey: 'browser-1', ownedTabIds: [TAB] },
  }));
  const tabs = new FakeTabs();
  tabs.currentSession = 'browser-1';
  tabs.tabs.set(TAB, { url: URL_, groupId: null, operationId: null });
  const approvals = new Repository(db, STORE.approvals, approvalRequestSchema);
  const engine = new WorkflowEngine({
    store: new IndexedDbWorkflowStore(db),
    approvals: { save: (approval: ApprovalRequest) => approvals.put(approval), get: (id: string) => approvals.get(id) },
    capabilities: buildCapabilities(tabs, {
      review: async (_tab, { snapshotId, handle, request }) => reviewTarget(snapshotId, handle, request),
      act: async (_tab, request, consequentialCapability, _pointer, reviewed) =>
        act(request, { ...(consequentialCapability ? { consequentialCapability } : {}), ...(reviewed ? { reviewed } : {}) }),
    }),
    definitions: WORKFLOW_DEFINITIONS,
  });
  const plan = labels.map((label) => ({
    title: `Press ${label}`,
    call: { tool: 'click', tabRef: 'T1', handle: snapshot.elements.find((element) => element.label === label)!.handle },
  }));
  const provider = {
    id: 'openai' as const, displayName: 'OpenAI',
    capabilities: async () => ({ streaming: true, cancellation: true, backgroundExecution: true, cloud: true, requiresKey: true, structuredOutput: true }),
    availability: async () => ({ status: 'available' as const, message: '' }),
    generate: async () => '',
    stream: async function* () { yield JSON.stringify({ reply: 'Here is a plan.', plan }); },
  };
  const result = await runModelTurn('s1', 'Search for the outline', {
    tabs,
    createWorkflowEngine: async () => engine,
    resolveProvider: async () => ({ kind: 'ready' as const, provider, providerId: 'openai' as const, model: 'synthetic', displayName: 'OpenAI', cloud: true }),
  });
  const pending = async () => (await approvals.all()).records.filter((approval) => approval.status === 'pending');
  return { result: result!, engine, pending, workflow: async () => (await new IndexedDbWorkflowStore(db).list())[0] };
}

const SEARCH = '<form id="search" action="/d2l/le/content/363/search"><input name="q" value="outline"><button>Search</button></form>';

describe('a form button in a plan', () => {
  it('asks about a search button, shows where it goes, and presses it once allowed', async () => {
    const { result, engine, pending, workflow } = await planClicks(SEARCH, ['Search']);
    expect(result.blockers).toEqual([]);
    const [question] = await pending();
    expect(question).toMatchObject({
      action: 'finalize-remote-draft', effect: expect.stringMatching(/will send this form to the site/),
      reviewed: { label: 'Search', formMethod: 'get', destination: 'https://school.brightspace.com/d2l/le/content/363/search' },
      sends: [expect.objectContaining({ name: 'q', value: 'outline' })],
    });
    expect(sent).toEqual([]);
    await engine.decideApproval(question!.id, true);
    expect(sent).toEqual(['search']);
    expect((await workflow())?.status).toBe('completed');
  });

  it('asks about an image button like any other submit button', async () => {
    const { result, engine, pending } = await planClicks(SEARCH.replace('<button>Search</button>', '<input type="image" alt="Search">'), ['Search']);
    expect(result.blockers).toEqual([]);
    const [question] = await pending();
    expect(question).toMatchObject({ action: 'finalize-remote-draft', reviewed: { label: 'Search', formMethod: 'get' } });
    expect(sent).toEqual([]);
    await engine.decideApproval(question!.id, true);
    expect(sent).toEqual(['search']);
  });

  it('says a form that posts may be final', async () => {
    const { pending } = await planClicks('<form id="own" method="post" action="/d2l/le/content/363/own"><button>Continue</button></form>', ['Continue']);
    expect((await pending())[0]).toMatchObject({ effect: expect.stringMatching(/may not be able to undo/), reviewed: { formMethod: 'post' } });
    expect(sent).toEqual([]);
  });

  it('drops a press Motion has no way to do, and keeps the rest of the plan', async () => {
    const { result, workflow } = await planClicks(`${SEARCH}<form method="post"><button>Send to class</button></form>`, ['Send to class', 'Search']);
    expect(result.blockers).toEqual([]);
    expect((await workflow())?.steps.map((step) => step.title)).toEqual(['Press Search']);
    expect(result.activity.map((entry) => entry.summary)).toContainEqual(expect.stringMatching(/Rejected tool request: Press Send to class/));
  });

  it('presses nothing once the student says no', async () => {
    const { engine, pending } = await planClicks(SEARCH, ['Search']);
    await engine.decideApproval((await pending())[0]!.id, false);
    expect(sent).toEqual([]);
  });
});
