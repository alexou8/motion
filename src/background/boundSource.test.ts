import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AI_PREFERENCES } from '@/core/ai/preferences';
import { checklistSchema, courseTaskSchema, EXTRACTION_VERSION, noteSchema, type PageContent } from '@/core/domain';
import { deleteDatabase, openDatabase } from '@/core/storage/db';
import { sessionRepository } from '@/core/storage/repositories';
import { Repository } from '@/core/storage/repository';
import { STORE } from '@/core/storage/schema';
import { workflowSchema, type StepContext } from '@/core/workflows';
import type { AgentSession } from '@/core/session';
import { FakeTabs } from '@/test/fakeTabs';
import { buildCapabilities } from './capabilities';
import { runModelTurn } from './modelTurn';

/** Synthetic pages: two assignments in one course, told apart only by id. */
const NOW = '2026-09-16T12:00:00.000Z';
const ORIGIN = 'https://school.brightspace.com';
const LAB = `${ORIGIN}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=363&db=101`;
const ESSAY = `${ORIGIN}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=363&db=202`;

const page = (url: string, requirement: string): PageContent => ({
  pageType: 'assignment', title: requirement, url, text: requirement, headings: [], links: [], resources: [], capturedAt: NOW,
  instructionBlocks: [{ text: `You must include ${requirement}.`, kind: 'list-item' }], warnings: [],
});
const LAB_PAGE = page(LAB, 'a circuit diagram');
const ESSAY_PAGE = page(ESSAY, 'three primary sources');
/** Answers with whatever the tab is showing at that moment. */
const reads = (tabs: FakeTabs, pages: PageContent[]) => async (tabId: number) =>
  pages.find((entry) => entry.url === tabs.tabs.get(tabId)?.url.replace(/&view=\d+$/, '')) ?? null;

async function seed(tabIds: number[], overrides: Partial<AgentSession> = {}) {
  const db = await openDatabase();
  await sessionRepository(db).put({
    id: 's', revision: 0, title: 'CP363 · Synthetic lab', goal: 'Work on the synthetic lab', courseId: 'd2l:363', taskId: null,
    status: 'active', createdAt: NOW, updatedAt: NOW,
    workspace: { groupId: null, groupTitle: '', sessionKey: 'session-1', ownedTabIds: tabIds, adoptedTabIds: [], releasedTabIds: [] },
    plan: { steps: [], currentStepId: null }, blockers: [], context: { sources: [] }, artifacts: [],
    agent: { providerId: 'openai', model: 'gpt-synthetic' }, conversation: [], activity: [], workflowIds: [], modelTurnGeneration: 0,
    pendingModelRequest: null, ...overrides,
  });
  db.close();
}

const checklists = async () => (await new Repository(await openDatabase(), STORE.checklists, checklistSchema).all()).records;
const stored = async () => (await sessionRepository(await openDatabase()).get('s'))!;

function step(action: 'create-checklist' | 'read-page' | 'analyze-rubric', input: Record<string, unknown>, current = async () => true): StepContext {
  const workflow = workflowSchema.parse({
    id: 'wf', definitionId: 'agent-turn', definitionVersion: 1, title: 'Synthetic', params: { sessionId: 's' },
    steps: [{ id: 'one', title: 'Synthetic step', action, risk: 'low', input }], createdAt: NOW, updatedAt: NOW,
  });
  return { workflow, step: workflow.steps[0]!, intentKey: 'wf:one:1', now: new Date(NOW), stillCurrent: current };
}

const provider = (plan: unknown[], generate: (prompt: { system?: string }) => string = () => '') => ({
  id: 'openai' as const, displayName: 'OpenAI',
  capabilities: async () => ({ streaming: true, cancellation: true, backgroundExecution: true, cloud: true, requiresKey: true, structuredOutput: true }),
  availability: async () => ({ status: 'available' as const, message: '' }),
  generate: async (request: { system?: string }) => generate(request),
  stream: async function* () { yield JSON.stringify({ reply: 'Planned.', plan }); },
});
const resolveWith = (made: ReturnType<typeof provider>) => async () =>
  ({ kind: 'ready' as const, provider: made, providerId: 'openai' as const, model: 'gpt-synthetic', displayName: 'OpenAI', cloud: true });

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
      local: { get: async () => ({ 'motion.preferences': { ...DEFAULT_AI_PREFERENCES, providerId: 'openai', cloudDisclosureAccepted: ['openai'] } }), set: async () => undefined },
    },
    alarms: { create: async () => undefined },
    permissions: { contains: async () => true },
  });
});

/** Runs a planned step for real, with the capabilities reading `pages`. */
async function plan(tabs: FakeTabs, call: Record<string, unknown>) {
  const created: { steps: { action: string; input: Record<string, unknown> }[] }[] = [];
  await runModelTurn('s', 'Plan this.', {
    tabs,
    resolveProvider: resolveWith(provider([{ title: 'Synthetic step', call }])),
    createWorkflowEngine: async () => ({
      create: async (_id: string, params: { steps: { action: string; input: Record<string, unknown> }[] }) => {
        created.push(params);
        return { id: 'wf' };
      },
      advance: async () => null,
      cancel: async () => null,
    }) as never,
  });
  return created[0]?.steps ?? [];
}

describe('planning a checklist', () => {
  const instructions = { url: LAB, title: 'Synthetic lab', kind: 'instructions' as const, excluded: false, provenance: LAB, excerpt: '', extractionVersion: EXTRACTION_VERSION };

  it('keeps the page the guard resolved instead of the first open tab', async () => {
    const tabs = new FakeTabs();
    const essay = tabs.addStudentTab(ESSAY);
    const lab = tabs.addStudentTab(LAB);
    await seed([essay, lab], { context: { sources: [instructions] } });
    const [planned] = await plan(tabs, { tool: 'build_checklist' });
    expect(planned?.input['url']).toBe(LAB);
    expect(planned?.input['tabId']).not.toBe(essay);
  });

  it('uses the only open page when nothing more specific is known', async () => {
    const tabs = new FakeTabs();
    const lab = tabs.addStudentTab(LAB);
    await seed([lab]);
    expect((await plan(tabs, { tool: 'build_checklist' }))[0]?.input).toMatchObject({ tabId: lab, url: LAB });
  });

  it('does not guess between several open pages', async () => {
    const tabs = new FakeTabs();
    await seed([tabs.addStudentTab(ESSAY), tabs.addStudentTab(LAB)]);
    expect(await plan(tabs, { tool: 'build_checklist' })).toEqual([]);
    expect((await stored()).activity.map((entry) => entry.summary).join(' ')).toMatch(/more than one page is open/);
  });
});

describe('building a checklist', () => {
  const run = (tabs: FakeTabs, context: StepContext) =>
    buildCapabilities(tabs, { askContent: reads(tabs, [LAB_PAGE, ESSAY_PAGE]) }).find((item) => item.action === context.step.action)!.execute(context);

  it('finds the open tab showing the page, even with view parameters added', async () => {
    const tabs = new FakeTabs();
    await seed([tabs.addStudentTab(ESSAY), tabs.addStudentTab(`${LAB}&view=1`)]);
    expect(await run(tabs, step('create-checklist', { url: LAB, destinationProvenance: 'observed-link' }))).toMatchObject({ kind: 'done', sourcesVisited: [LAB] });
    expect(tabs.opened).toBe(0);
    expect((await checklists())[0]?.items[0]?.text).toContain('circuit diagram');
  });

  it.each(['create-checklist', 'read-page'] as const)('%s stops when the tab has moved to another page', async (action) => {
    const tabs = new FakeTabs();
    const tab = tabs.addStudentTab(ESSAY);
    await seed([tab]);
    expect(await run(tabs, step(action, { tabId: tab, url: LAB }))).toMatchObject({ kind: 'blocked', reason: expect.stringMatching(/showing a different page/) });
    expect(await checklists()).toEqual([]);
    expect((await stored()).context.sources).toEqual([]);
  });

  it.each(['create-checklist', 'read-page'] as const)('%s will not read a tab outside the workspace', async (action) => {
    const tabs = new FakeTabs();
    const tab = tabs.addStudentTab(LAB);
    await seed([]);
    expect(await run(tabs, step(action, { tabId: tab, url: LAB }))).toMatchObject({ kind: 'blocked' });
  });

  it('saves nothing once the student has stopped it', async () => {
    const tabs = new FakeTabs();
    const tab = tabs.addStudentTab(LAB);
    await seed([tab]);
    expect(await run(tabs, step('create-checklist', { tabId: tab, url: LAB }, async () => false))).toMatchObject({ kind: 'skipped' });
    expect(await checklists()).toEqual([]);
  });
});

describe('reviewing a draft', () => {
  async function note(id: string, text: string, overrides: Record<string, unknown> = {}) {
    await new Repository(await openDatabase(), STORE.notes, noteSchema).put(noteSchema.parse({
      id, courseId: 'd2l:363', taskId: null, title: `Synthetic ${id}`, tags: [],
      blocks: [{ id: `${id}-1`, origin: 'student', text, createdAt: NOW }], createdAt: NOW, updatedAt: NOW, ...overrides,
    }));
  }
  async function review(input: Record<string, unknown>) {
    const prompts: string[] = [];
    const tabs = new FakeTabs();
    const outcome = await buildCapabilities(tabs, {
      resolveProvider: resolveWith(provider([], (request) => { prompts.push(request.system ?? ''); return 'Synthetic review.'; })),
    }).find((item) => item.action === 'analyze-rubric')!.execute(step('analyze-rubric', input));
    return { outcome, prompt: prompts.join('\n') };
  }

  it('reviews the selected note and no other', async () => {
    await seed([]);
    await note('chosen', 'The chosen draft text.');
    await note('other', 'An unrelated draft.');
    const { outcome, prompt } = await review({ noteId: 'chosen' });
    expect(outcome.kind).toBe('done');
    expect(prompt).toContain('The chosen draft text.');
    expect(prompt).not.toContain('An unrelated draft.');
  });

  it('sends the draft however much the sources hold, and says when it was cut', async () => {
    const excerpt = (n: number) => ({ url: `${ORIGIN}/reading-${n}`, title: `Reading ${n}`, kind: 'reading' as const, provenance: 'observed page', excerpt: `Source ${n} `.padEnd(8_000, 's'), extractionVersion: EXTRACTION_VERSION, excluded: false });
    await seed([], { context: { sources: [excerpt(1), excerpt(2), excerpt(3)] } } as Partial<AgentSession>);
    await note('short', 'My thesis is synthetic.');
    const short = await review({ noteId: 'short' });
    expect(short.prompt).toContain('My thesis is synthetic.');
    expect(short.prompt).toContain('Source 1');
    expect(short.outcome).toEqual({ kind: 'done', result: 'Created a note with OpenAI.' });

    await note('long', `Opening line. ${'d'.repeat(30_000)}`);
    const long = await review({ noteId: 'long' });
    expect(long.prompt).toContain('Opening line.');
    expect(long.prompt).toContain('Source 1');
    expect(long.prompt.length).toBeLessThanOrEqual(24_000);
    expect(long.outcome).toMatchObject({ kind: 'done', result: expect.stringMatching(/Only the first [\d,]+ of 30,014 characters of this draft/) });
    const saved = (await new Repository(await openDatabase(), STORE.notes, noteSchema).all()).records;
    expect(saved.some(({ blocks }) => /^\[Only the first .*\]\n\nSynthetic review\.$/.test(blocks[0]!.text))).toBe(true);
  });

  it('contacts nobody about a draft with no text', async () => {
    await seed([]);
    await note('blank', '   ');
    const { outcome, prompt } = await review({ noteId: 'blank' });
    expect(outcome).toMatchObject({ kind: 'blocked', reason: expect.stringMatching(/nothing was sent/) });
    expect(prompt).toBe('');
  });

  it('asks which one when several could be meant, and says when there is none', async () => {
    await seed([]);
    expect((await review({})).outcome).toMatchObject({ kind: 'blocked', reason: expect.stringMatching(/no draft/i) });
    await note('one', 'First.');
    expect((await review({})).prompt).toContain('First.');
    await seed([]);
    await note('two', 'Second.');
    const { outcome, prompt } = await review({});
    expect(outcome).toMatchObject({ kind: 'blocked', reason: expect.stringMatching(/which/i) });
    expect(prompt).toBe('');
  });

  it('refuses a note that is gone or belongs to other work', async () => {
    await new Repository(await openDatabase(), STORE.tasks, courseTaskSchema).all();
    await seed([], { taskId: 'd2l:363:assignment:101' });
    await note('elsewhere', 'Another course.', { courseId: 'd2l:999' });
    await note('other-task', 'Another task.', { taskId: 'd2l:363:assignment:202' });
    for (const noteId of ['missing', 'elsewhere', 'other-task']) {
      const { outcome, prompt } = await review({ noteId });
      expect(outcome.kind).toBe('blocked');
      expect(prompt).toBe('');
    }
  });
});
