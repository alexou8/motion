/**
 * A checklist that follows its page, end to end in the built extension: ticks
 * and the student's own items survive a new reading, and changes are flagged.
 *
 * The assignment is synthetic and served from this file; all other network
 * access is blocked.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { firstRunSettings } from './firstRun.mjs';

const dist = join(resolve(import.meta.dirname, '../..'), 'dist');
const ASSIGNMENT = 'https://mylearningspace.wlu.ca/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=999999&db=101';
const screenshots = process.env.MOTION_SCREENSHOTS_DIR;

/** What the assignment asks for now; the test edits it as an instructor would. */
let instructions = ['Write between 900 and 1200 words.', 'Include a labelled sketch map.', 'Cite at least 3 sources in APA style.'];
const due = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric' }).format(Date.now() + 9 * 86_400_000);
const assignment = () => `<!doctype html><html lang="en"><head><title>Site Report - CS101 Example Course</title></head>
  <body><main class="d2l-page-main"><h1>Site Report</h1><p class="d2l-dates-text">Due on ${due} 11:59 PM</p><div class="d2l-htmlblock"><h2>Instructions</h2>
  <ul>${instructions.map((line) => `<li>${line}</li>`).join('')}</ul></div></main></body></html>`;

const profile = await mkdtemp(join(tmpdir(), 'motion-checklist-'));
const context = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.MOTION_CHROME ??
    (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : chromium.executablePath()),
  headless: true,
  locale: 'en-US',
  viewport: { width: 390, height: 1000 },
  args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`, '--host-resolver-rules=MAP * ~NOTFOUND'],
});

let checks = 0;
function check(label, condition) {
  assert.ok(condition, label);
  checks += 1;
  console.log(`PASS ${label}`);
}

try {
  await context.route('https://**/*', (route) =>
    route.request().url().split('#')[0] === ASSIGNMENT
      ? route.fulfill({ contentType: 'text/html', body: assignment() })
      : route.abort());
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  await firstRunSettings(context);
  const panel = await context.newPage();
  const errors = [];
  panel.on('pageerror', (error) => errors.push(error.message));
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/sidepanel/index.html`);
  const page = await context.newPage();
  await page.goto(ASSIGNMENT);
  await page.bringToFront();
  await panel.waitForFunction(async () =>
    (await chrome.runtime.sendMessage({ type: 'get-state' }))?.result?.page?.pageType === 'assignment', null, { polling: 100 });

  await panel.getByRole('button', { name: 'Read this page', exact: true }).first().click();
  await panel.waitForFunction(async () =>
    (await chrome.runtime.sendMessage({ type: 'get-state' }))?.result?.tasks.length === 1, null, { polling: 100 });
  await panel.locator('#home-composer').fill('Work on Site Report');
  await panel.getByRole('button', { name: 'Start' }).click();
  const composer = panel.getByRole('textbox', { name: 'Message Motion' });
  const build = async () => {
    await composer.fill('Open everything I need');
    await panel.getByRole('button', { name: 'Send', exact: true }).click();
  };
  await composer.waitFor();
  // Playwright cannot serve the first request of a tab an extension opens, so
  // the student adds their own tab and Motion has no reason to open another.
  await page.bringToFront();
  await panel.getByRole('button', { name: 'Add this tab' }).click();
  await panel.getByText(/^Your tab/).waitFor();
  await build();

  const list = panel.getByRole('region', { name: 'Site Report checklist' });
  const box = (name) => list.getByRole('checkbox', { name, exact: true });
  /** The box shows what was saved, so it turns on once the worker has answered. */
  const tick = async (name) => {
    await box(name).click();
    await list.locator('li', { has: panel.getByRole('checkbox', { name, exact: true }) }).getByRole('img', { name: 'Done' }).waitFor();
  };
  await box('Include a labelled sketch map.').waitFor();
  check('the session opens its checklist in place', (await list.getByRole('checkbox').count()) === 3);
  check('a page already in the workspace is not opened again', context.pages().filter((open) => open.url().startsWith(ASSIGNMENT)).length === 1);
  await tick('Write between 900 and 1200 words.');
  await tick('Include a labelled sketch map.');
  const fill = (name) => list.getByRole('img', { name }).first().evaluate((marker) => getComputedStyle(marker).backgroundColor);
  check('a finished item looks different from a pending one', (await fill('Done')) !== (await fill('Pending')));
  await list.getByLabel('Add your own item').fill('Ask a friend to proofread');
  await panel.keyboard.press('Enter');
  await tick('Ask a friend to proofread');
  check('a student can add an item of their own', await list.getByText('Added by you').isVisible());

  instructions = ['Write between 1000 and 1500 words.', 'Include a labelled sketch map.', 'Upload one PDF file.'];
  for (const open of context.pages()) if (open.url() === ASSIGNMENT) await open.reload();
  await build();
  await box('Upload one PDF file.').waitFor();
  check('the activity says what changed',
    (await panel.getByText(/Updated the checklist: 1 new, 1 reworded, 1 no longer found on the page/).count()) > 0);
  const artifacts = await panel.evaluate(async () =>
    (await chrome.runtime.sendMessage({ type: 'get-state' })).result.activeSession.artifacts.length);
  check('reading the page again updates the same checklist', artifacts === 1);
  check('ticks and the student’s own item survive',
    (await box('Include a labelled sketch map.').isChecked()) && (await box('Ask a friend to proofread').isChecked()));
  check('a reworded instruction keeps its tick and shows what it said before',
    (await box('Write between 1000 and 1500 words.').isChecked()) &&
      (await list.getByText(/changed after you ticked this/).innerText()).includes('Write between 900 and 1200 words.'));
  check('an instruction the page dropped stays until the student decides',
    (await box('Cite at least 3 sources in APA style.').count()) === 1 &&
      (await list.getByText(/no longer finds this on the page/).count()) === 1);

  if (screenshots) {
    await mkdir(screenshots, { recursive: true });
    for (const colorScheme of ['light', 'dark']) {
      await panel.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await list.scrollIntoViewIfNeeded();
      await list.screenshot({ path: join(screenshots, `checklist-${colorScheme}.png`) });
    }
  }
  if (process.env.MOTION_AXE_PATH) {
    await panel.evaluate(readFileSync(process.env.MOTION_AXE_PATH, 'utf8'));
    for (const colorScheme of ['light', 'dark']) {
      await panel.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await panel.waitForTimeout(200);
      const violations = await panel.evaluate(async () => (await axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa', 'best-practice'] },
      })).violations.map((item) => ({ id: item.id, nodes: item.nodes.map((node) => node.target) })));
      check(`${colorScheme} checklist has no axe violations`, violations.length === 0 || (console.log(JSON.stringify(violations)), false));
    }
  }

  await list.getByRole('button', { name: 'Got it for Write between 1000 and 1500 words.' }).focus();
  await panel.keyboard.press('Enter');
  await list.getByText(/changed after you ticked this/).waitFor({ state: 'detached' });
  await list.getByRole('button', { name: 'Remove Cite at least 3 sources in APA style.' }).click();
  await box('Cite at least 3 sources in APA style.').waitFor({ state: 'detached' });
  check('each change can be settled in the panel', true);
  for (const width of [390, 320]) {
    await panel.setViewportSize({ width, height: 900 });
    check(`the checklist reflows at ${width}px`, await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  }
  check('the panel raises no uncaught errors', errors.length === 0 || (console.log(errors), false));
  console.log(`${checks}/${checks} living checklist checks passed`);
} finally {
  await context.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
