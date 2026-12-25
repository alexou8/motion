/**
 * The guided steps. Each one drives the real panel and is ticked only when the
 * real state shows it happened, whether the guide or the visitor did it.
 *
 * To add a scene, add an entry here (and a page in `course.ts` if it needs
 * one). Nothing else has to change.
 */
import { NO_GROUP, type DemoBrowser } from './browser';
import { ASSIGNMENT_TITLE, PAGES, samePage, type PageName } from './course';
import { COMPOSER, until, type PanelDriver } from './panelDriver';

export interface SceneContext {
  browser: DemoBrowser;
  panel: PanelDriver;
  /** Shows a course page in the visitor's own tab. */
  visit(page: PageName): Promise<void>;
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
const FIND_SOURCE = /^Find in /;
const SOURCE_LINK = 'a[href*=":~:text="]';

const dialog = ({ panel }: SceneContext) =>
  panel.document()?.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"], dialog[open]') ?? null;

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
    id: 'deadline',
    title: 'Read a deadline',
    body: 'Motion reads the course page and lists what is due. Each date keeps the words it came from and how sure Motion is. One date here has no time zone, so Motion asks you to check it.',
    action: 'Show where a date came from',
    async run({ panel, visit, say }) {
      await visit('assignments');
      if (!panel.find(DATE_RECEIPT, 'summary')) await panel.press(/^Read this page/);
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
  // SLOT: "Your syllabus and calendar disagree". The deadline conflict scene
  // goes here once that feature is on this branch.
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
