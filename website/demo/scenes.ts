/**
 * The guided steps. Each one drives the real panel and is ticked only when the
 * real state shows it happened, whether the guide or the visitor did it.
 *
 * To add a scene, add an entry here (and a page in `course.ts` if it needs
 * one). Nothing else has to change.
 */
import { NO_GROUP, type DemoBrowser } from './browser';
import { ASSIGNMENT_TITLE, PAGES, SECOND_ASSIGNMENT_TITLE, samePage, type PageName } from './course';
import { COMPOSER, until, type PanelDriver } from './panelDriver';

export interface SceneContext {
  browser: DemoBrowser;
  panel: PanelDriver;
  /** Shows a course page in the visitor's own tab. */
  visit(page: PageName, options?: { reload?: boolean }): Promise<void>;
  /** Brings a table row of the open course page into view, giving the panel the room. */
  showRow(text: string): void;
  say(message: string): void;
}

export interface Scene {
  id: string;
  title: string;
  /** What to look for, in one or two sentences. */
  body: string;
  action: string;
  run(context: SceneContext): Promise<void>;
  isDone(context: SceneContext): boolean;
}

const FORM_REPLY = 'First I will look at the controls';
const DATE_RECEIPT = /^How Motion read this date/;
const DISAGREE = /^The syllabus and the assignment list disagree by/;
const MOVED = /^The assignment list moved this date/;
const STATEMENT = 'li p';
const FIND_SOURCE = /^Find in /;
const SOURCE_LINK = 'a[href*=":~:text="]';

const dialog = ({ panel }: SceneContext) =>
  panel.document()?.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"], dialog[open]') ?? null;

/** The visitor reads the assignment list once; later steps rely on it. */
async function readAssignments({ panel, visit }: SceneContext): Promise<void> {
  if (panel.find(DATE_RECEIPT, 'summary')) return;
  await visit('assignments');
  await panel.press(/^Read this page/);
  await panel.waitFor(DATE_RECEIPT, 'summary');
}

async function buildChecklist({ panel, visit }: SceneContext): Promise<void> {
  if (panel.find(FIND_SOURCE, SOURCE_LINK)) return;
  await visit('assignment');
  await panel.press(/^Read this page/);
  await panel.press(new RegExp(`^Work on ${ASSIGNMENT_TITLE}`));
  await until(() => panel.document()?.querySelector(COMPOSER), 'the workspace');
  await panel.send('Open everything I need');
  await panel.waitFor(FIND_SOURCE, SOURCE_LINK);
}

export const SCENES: readonly Scene[] = [
  {
    id: 'conflict',
    title: 'Your syllabus and Brightspace disagree',
    body: `This course gives two dates for the ${ASSIGNMENT_TITLE}: one in the assignment list, another in the syllabus table. Motion reads both pages and shows them side by side. Reminders use the earlier date until you pick one.`,
    action: 'Read both pages',
    async run(context) {
      const { panel, visit, showRow, say } = context;
      if (!panel.find(DISAGREE, STATEMENT)) {
        await readAssignments(context);
        await visit('syllabus');
        await panel.press(/^Read this page/);
      }
      await panel.waitFor(DISAGREE, STATEMENT);
      await visit('syllabus');
      showRow(ASSIGNMENT_TITLE);
      panel.reveal(await panel.waitFor(/^Check these dates/, 'h3'), 'start');
      say('Each date keeps its exact wording and a link to the page. Choose one, or set your own. No AI decides this.');
    },
    isDone: ({ panel }) => panel.find(DISAGREE, STATEMENT) !== null,
  },
  {
    id: 'moved',
    title: 'A deadline moves',
    body: `The made-up instructor now brings the ${SECOND_ASSIGNMENT_TITLE} forward. When you next read the page, Motion keeps the old date beside the new one and says when it noticed.`,
    action: 'Move the date and read again',
    async run(context) {
      const { browser, panel, visit, say } = context;
      if (!panel.find(MOVED, STATEMENT)) {
        await readAssignments(context);
        browser.course.samplingPlanMoved = true;
        await visit('assignments', { reload: true });
        await panel.press(/^Read this page/);
      }
      panel.reveal((await panel.waitFor(MOVED, STATEMENT)).closest('li')!);
      say('The demo changed the course page, as an instructor would. Motion compared what it read before with what it read now.');
    },
    isDone: ({ panel }) => panel.find(MOVED, STATEMENT) !== null,
  },
  {
    id: 'deadline',
    title: 'Check where a date came from',
    body: 'Each date keeps the words it came from and how sure Motion is. One date here has no time zone, so Motion asks you to check it.',
    action: 'Show where a date came from',
    async run(context) {
      const { panel, visit, say } = context;
      await readAssignments(context);
      await visit('assignments');
      const receipt = await panel.waitFor(DATE_RECEIPT, 'summary');
      if (!(receipt.parentElement as HTMLDetailsElement).open) receipt.click();
      panel.reveal(receipt);
      say('The receipt shows the page’s own words, how sure Motion is and when it was read.');
    },
    isDone: ({ panel }) =>
      [...(panel.document()?.querySelectorAll('details[open] > summary') ?? [])].some((summary) =>
        DATE_RECEIPT.test(summary.textContent?.trim() ?? ''),
      ),
  },
  {
    id: 'checklist',
    title: 'Build a checklist',
    body: 'Motion turns the instructions into a checklist without using AI. Every item links back to the sentence it came from.',
    action: 'Build it and find a source',
    async run(context) {
      await buildChecklist(context);
      await context.panel.press(FIND_SOURCE, SOURCE_LINK);
      context.say('The first item’s sentence is highlighted on the course page. Try the link on any other item.');
    },
    isDone: ({ browser }) => browser.shownSources.some((url) => samePage(url, PAGES.assignment)),
  },
  {
    id: 'approval',
    title: 'Try to submit',
    body: 'Submitting always needs a fresh yes from you, for this one button on this one page. The assistant’s two replies in this step are scripted. The checks they go through are not.',
    action: 'Ask Motion to submit',
    async run(context) {
      const { browser, panel, say } = context;
      await buildChecklist(context);
      if (!panel.find(/^Review/)) {
        await panel.send('Look at the submission form');
        await until(() => panel.document()?.body.innerText.includes(FORM_REPLY), 'the first reply');
        await panel.send('Submit it for me');
      }
      await panel.waitFor(/^Review/);
      // Motion acts in the tab it opened, so show that one.
      const target = browser.listTabs().find((tab) => tab.groupId !== NO_GROUP);
      if (target) browser.activate(target.id);
      await panel.press(/^Review/);
      await until(() => dialog(context), 'the approval');
      say('Motion has stopped. Read the target, then confirm or decline. Confirming presses the real Submit button on the made-up page.');
    },
    isDone: (context) => dialog(context) !== null,
  },
  {
    id: 'quiz',
    title: 'Open a timed quiz',
    body: 'Inside a quiz attempt Motion stands back. The panel offers no actions, and the worker refuses a command even if something sends one anyway.',
    action: 'Open the quiz and send a command',
    async run({ browser, panel, visit, say }) {
      await visit('quizAttempt');
      await panel.waitFor(/standing back|Restricted mode/i, 'h1, h2, h3, p, strong, span');
      say(`The background worker refused: “${await browser.commandFromGuide('start-workspace')}”`);
    },
    isDone: ({ browser }) => browser.trace.some((entry) => entry.outcome === 'refused'),
  },
];
