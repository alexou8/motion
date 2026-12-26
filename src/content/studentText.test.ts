import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { d2lAdapter } from '@/core/adapters';
import { buildStepContext } from '@/core/agent/context';
import { buildAgentPrompt } from '@/core/agent/prompt';
import { buildTrustedRefs } from '@/core/agent/refs';
import { buildPrompt, composeChatPrompt } from '@/core/assist';
import { deriveLinksFromPage } from '@/core/graph/derive';
import { EXTRACTION_VERSION, type Course, type CourseTask } from '@/core/domain';
import { agentSessionSchema } from '@/core/session';

/**
 * Nothing the student typed on a page enters a prompt. A marker word goes into
 * every place they can type, the page is read the way Motion reads it, and the
 * finished prompts are searched for it. The page is synthetic.
 */
const DRAFT = 'zanzibar';
const NOW = new Date('2026-09-01T12:00:00.000Z');
const LMS = 'https://school.brightspace.com';
const TOPIC = `${LMS}/d2l/le/363/discussions/topics/11/View`;
const ASSIGNMENT = `${LMS}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=363&db=11`;
const MODULE = `${LMS}/d2l/le/content/363/Home`;

/** Places a student types, each written the way a page might mark it up. */
const TYPED: [string, string][] = [
  ['an editor that holds the first heading', `<div contenteditable="true"><h1 class="d2l-page-title">${DRAFT}</h1><h2>${DRAFT}</h2><p>${DRAFT}</p></div>`],
  ['an editor with no label', `<div contenteditable="true" role="textbox">${DRAFT}</div>`],
  ['a plain-text editor', `<div contenteditable="plaintext-only" tabindex="0">${DRAFT}</div>`],
  ['a text box with a saved draft', `<textarea>${DRAFT}</textarea>`],
  ['a text box inside its label', `<label>Reply <textarea>${DRAFT}</textarea></label>`],
  ['an editor inside a label', `<label>Reply <span contenteditable="true">${DRAFT}</span><input name="subject"></label>`],
  ['an input', `<input name="subject" value="${DRAFT}"><input type="search" value="${DRAFT}">`],
  ['a control labelled by an editor', `<div id="own" contenteditable="true">${DRAFT}</div><button aria-labelledby="own">Go</button><input aria-labelledby="own">`],
  ['a control whose label names an editor', `<label for="field"><span contenteditable="true">${DRAFT}</span></label><input id="field">`],
  ['a link and a button inside an editor', `<div contenteditable="true"><a href="/d2l/le/content/363/viewContent/9/View">Rubric ${DRAFT}</a><button>${DRAFT}</button><a href="/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=363&db=12">${DRAFT}</a></div>`],
  ['a link around an editor', `<a href="/d2l/le/content/363/viewContent/9/View">Rubric <span contenteditable="true">${DRAFT}</span></a>`],
  ['an editor in a list of items', `<ul><li class="d2l-datalist-item"><a href="/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=363&db=12">Report</a> <span contenteditable="true">${DRAFT} due October 14, 2026</span></li></ul>`],
  ['an editor where the course name goes', `<div class="course-name" contenteditable="true">${DRAFT}</div>`],
  ['an editor drawn by a component', '<x-editor></x-editor>'],
];

function show(html: string, url: string): void {
  vi.stubGlobal('location', new URL(url));
  document.title = 'Week 3 - CP363 - Synthetic Course';
  document.body.innerHTML = `<main><p>Compare two sources.</p>${html}</main>`;
  const host = document.querySelector('x-editor');
  if (host) host.attachShadow({ mode: 'open' }).innerHTML =
    `<h1>${DRAFT}</h1>`.replace('<h1>', '<div contenteditable="true" role="textbox"><h1>').concat('</div>', `<textarea>${DRAFT}</textarea>`);
}

/** Every prompt a page can end up in, built from what Motion reads off it. */
async function promptsFrom(url: string): Promise<Record<string, string>> {
  const input = { url, document, now: NOW, timeZone: 'America/Toronto' };
  const content = d2lAdapter.extractPageContent(input);
  const course = d2lAdapter.extractCourse(input) as Course;
  const tasks = d2lAdapter.extractTasks(input) as CourseTask[];
  const { buildSnapshot } = await import('./actor');
  const snapshot = buildSnapshot();
  const session = agentSessionSchema.parse({
    id: 'session-1', courseId: course.id, taskId: null, title: content.title, goal: `Work on ${content.title}`, status: 'active',
    createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), plan: { steps: [], currentStepId: null }, agent: { providerId: null, model: null },
    workspace: { groupId: null, groupTitle: '', sessionKey: null, ownedTabIds: [7], adoptedTabIds: [], releasedTabIds: [] },
    context: { sources: [{ url: content.url, title: content.title, kind: 'instructions', excluded: false, provenance: content.url, excerpt: content.text, extractionVersion: EXTRACTION_VERSION }] },
  });
  const refs = buildTrustedRefs(session, {
    links: deriveLinksFromPage(content, course, tasks[0] ?? null, NOW.toISOString()),
    tabs: [{ tabId: 7, url }], snapshots: { 7: snapshot }, tasks, notes: [],
  });
  return {
    chat: buildPrompt(composeChatPrompt({ pageTitle: content.title, pageText: content.text, headings: content.headings, question: 'What is due?', history: [] })),
    agent: buildAgentPrompt({
      session, goalText: 'Plan this week', refs, stepContext: buildStepContext(session, []),
      pageContent: { url: content.url, title: content.title, text: content.text },
    }),
    // What later prompts are built from: checklists, resources, dates and the course itself.
    stored: JSON.stringify([content, course, tasks, d2lAdapter.extractDateMentions(input), snapshot]),
  };
}

describe('what the student types on a page', () => {
  beforeEach(() => { document.body.innerHTML = ''; });
  afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); document.title = ''; });

  it.each(TYPED.flatMap(([what, html]) => [TOPIC, ASSIGNMENT, MODULE].map((url) => [what, new URL(url).pathname, url, html] as const)))(
    'keeps %s on %s out of every prompt', async (_what, _path, url, html) => {
      show(html, url);
      expect(document.body.innerHTML.includes(DRAFT) || document.querySelector('x-editor')).toBeTruthy();
      const prompts = await promptsFrom(url);
      expect(prompts['chat']).toContain('Compare two sources.');
      expect(prompts['agent']).toContain('source titles');
      for (const [name, prompt] of Object.entries(prompts)) expect(prompt, name).not.toContain(DRAFT);
    });

  it('keeps what they searched for out of the address a prompt names', async () => {
    show('<p>Results</p>', `${MODULE}?searchString=${DRAFT}`);
    const { chat, agent } = await promptsFrom(`${MODULE}?searchString=${DRAFT}`);
    expect(chat).not.toContain(DRAFT);
    expect(agent).not.toContain(DRAFT);
  });

  it('still names the page and its controls by what the course wrote', async () => {
    show(`<div contenteditable="true"><h1>${DRAFT}</h1></div><h1>Discussion: field notes</h1><label>Reply <textarea>${DRAFT}</textarea></label><button>Attach a file</button>`, TOPIC);
    const { chat, agent } = await promptsFrom(TOPIC);
    expect(chat).toContain('Discussion: field notes');
    expect(agent).toMatch(/: Reply\n.*: Attach a file/);
  });
});
