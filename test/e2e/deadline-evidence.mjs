/**
 * Conflicting and moved deadlines, end to end in the built extension: the page
 * the student opens, the worker, storage and the panel.
 *
 * Every page below is synthetic and served from this file; all other network
 * access is blocked. Dates are counted from today so nothing here expires.
 */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright';
import { firstRunSettings } from './firstRun.mjs';

const root = resolve(import.meta.dirname, '../..');
const dist = join(root, 'dist');
const ORIGIN = 'https://mylearningspace.wlu.ca';
const LIST = '/d2l/lms/dropbox/user/folders_list.d2l?ou=999999';
const SYLLABUS = '/d2l/le/content/999999/viewContent/12/View';
const NEWS = '/d2l/lms/news/main.d2l?ou=999999';
const screenshots = process.env.MOTION_SCREENSHOTS_DIR;

const day = (offset) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', year: 'numeric' }).format(date);
};
const shown = (offset) => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' }).format(date);
};

/** What the synthetic course says now; the test edits it as an instructor would. */
const course = { lab: 12, essay: 20, syllabusLab: 10 };
const row = (id, title, offset) => `<div class="d2l-datalist-item">
  <a href="/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=999999&amp;db=${id}">${title}</a>
  <span class="d2l-dates-text">Due ${day(offset)} 11:59 PM</span></div>`;
const html = (title, body) => `<!doctype html><html lang="en"><head><title>${title} - CS101 Example Course</title></head>
  <body><main class="d2l-page-main"><h1>${title}</h1>${body}</main></body></html>`;
const pages = {
  '/d2l/lms/dropbox/user/folders_list.d2l': () => html('Assignments',
    row(101, 'Circuit Analysis Lab', course.lab) + row(102, 'Comparative Essay Plan', course.essay)),
  '/d2l/le/content/999999/viewContent/12/View': () => html('Course Syllabus', `<table>
    <tr><th>Assessment</th><th>Weight</th><th>Due date</th></tr>
    <tr><td>Circuit Analysis Lab</td><td>10%</td><td>${day(course.syllabusLab)} at 11:59 p.m.</td></tr></table>`),
  '/d2l/lms/news/main.d2l': () => html('Announcements',
    `<article><h2>Peer review</h2><p>The outline for the Comparative Essay Plan is due ${day(6)}.</p></article>`),
};

const profile = await mkdtemp(join(tmpdir(), 'motion-deadlines-'));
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
async function until(read, accept, label) {
  const end = Date.now() + 10_000;
  let last;
  while (Date.now() < end) {
    last = await read();
    if (accept(last)) return last;
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Timed out: ${label}; last value: ${JSON.stringify(last)?.slice(0, 600)}`);
}

try {
  await context.route('https://**/*', async (route) => {
    const url = new URL(route.request().url());
    const page = url.origin === ORIGIN ? pages[url.pathname] : undefined;
    return page ? route.fulfill({ contentType: 'text/html', body: page() }) : route.abort();
  });
  let [worker] = context.serviceWorkers();
  if (!worker) worker = await context.waitForEvent('serviceworker');
  await firstRunSettings(context);
  const panel = await context.newPage();
  const errors = [];
  panel.on('pageerror', (error) => errors.push(error.message));
  await panel.goto(`chrome-extension://${new URL(worker.url()).host}/src/sidepanel/index.html`);
  const page = await context.newPage();

  const getState = async () => (await panel.evaluate(() => chrome.runtime.sendMessage({ type: 'get-state' })))?.result;
  const task = async (title) => (await getState())?.tasks.find((entry) => entry.title === title);
  const lab = () => task('Circuit Analysis Lab');
  const essay = () => task('Comparative Essay Plan');
  /** Opens a course page and reads it, as the student does with "Read this page". */
  async function read(path) {
    await page.goto(`${ORIGIN}${path}`);
    await page.bringToFront();
    await until(getState, (state) => state?.connection === 'supported' && state.page.url === `${ORIGIN}${path}`, 'page observed');
    const before = await panel.evaluate(async () => (await chrome.storage.session.get('motion.courseworkRevision'))['motion.courseworkRevision'] ?? null);
    await panel.getByRole('button', { name: 'Read this page', exact: true }).first().click();
    await until(
      () => panel.evaluate(async () => (await chrome.storage.session.get('motion.courseworkRevision'))['motion.courseworkRevision'] ?? null),
      (now) => now !== before, 'page read',
    );
  }
  const open = async (path) => {
    await page.goto(`${ORIGIN}${path}`);
    await page.bringToFront();
  };
  const card = (title) => panel.getByRole('listitem').filter({ has: panel.getByRole('heading', { name: title, level: 4 }) });
  const capture = async (name) => {
    if (!screenshots) return;
    await mkdir(screenshots, { recursive: true });
    // A tab in the background is not repainted.
    await panel.bringToFront();
    for (const colorScheme of ['light', 'dark']) {
      await panel.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await panel.waitForTimeout(200);
      await panel.screenshot({ path: join(screenshots, `${name}-${colorScheme}.png`), fullPage: false });
    }
  };

  await open(LIST);
  await read(LIST);
  await until(lab, Boolean, 'assignment list stored');
  check('one source on its own is not a conflict', (await panel.getByText(/Check these dates/).count()) === 0);

  await read(SYLLABUS);
  await card('Circuit Analysis Lab').getByText('The syllabus and the assignment list disagree by 2 days.').waitFor();
  check('a syllabus that contradicts the assignment list is shown at the top of the deadlines', true);
  const conflict = card('Circuit Analysis Lab');
  const evidence = await conflict.getByRole('list', { name: 'What each source says' }).innerText();
  check('both dates are shown side by side with their exact wording',
    evidence.includes(shown(10)) && evidence.includes(shown(12)) &&
      evidence.includes(`Due: ${day(10)} at 11:59 p.m.`) && evidence.includes(`Due ${day(12)} 11:59 PM`));
  const columns = await conflict.getByRole('list', { name: 'What each source says' }).getByRole('listitem').evaluateAll(
    (items) => items.map((item) => { const box = item.getBoundingClientRect(); return { x: box.x, y: box.y }; }));
  check('the two sources sit side by side at 390px', columns.length === 2 && columns[0].y === columns[1].y && columns[0].x !== columns[1].x);
  check('the earlier date applies until the student answers', (await lab()).due.raw.includes(day(10)));
  await conflict.scrollIntoViewIfNeeded();
  await capture('deadline-conflict');

  if (process.env.MOTION_CAPTURE_STORE === '1') {
    const { captureConflict } = await import('../../scripts/capture-store-assets.mjs');
    await captureConflict(context, panel);
  }

  await read(NEWS);
  await panel.getByText(/Dates that may belong to your work · 1/).waitFor();
  check('a date for part of the work is offered, not applied', (await essay()).due.raw.includes(day(20)));

  const openAll = (isOpen) => panel.evaluate((value) => document.querySelectorAll('main details').forEach((details) => { details.open = value; }), isOpen);
  await openAll(true);
  await panel.getByRole('list', { name: 'Dates on record' }).first().waitFor();
  const small = await panel.evaluate(() => [...document.querySelectorAll('main blockquote, main p.text-attention, main dd:nth-of-type(1)')]
    .filter((element) => element.checkVisibility() && parseFloat(getComputedStyle(element).fontSize) < 13)
    .map((element) => element.textContent));
  check('quoted wording and warnings are at least 13px', small.length === 0 || (console.log(small), false));
  await capture('deadline-offer');
  await openAll(false);

  const useList = conflict.getByRole('button', { name: /Use this date.*assignment list/ });
  await useList.focus();
  await panel.keyboard.press('Enter');
  await conflict.waitFor({ state: 'detached' });
  check('a source can be chosen from the keyboard, and it applies', (await lab()).due.raw.includes(day(12)));
  check('focus returns to the deadlines heading',
    await panel.getByRole('heading', { name: 'Deadlines', exact: true }).evaluate((element) => element === document.activeElement));

  await read(SYLLABUS);
  await read(LIST);
  check('reading both pages again keeps the choice',
    (await lab()).due.raw.includes(day(12)) && (await panel.getByText(/Check these dates/).count()) === 0);

  course.syllabusLab = 8;
  await read(SYLLABUS);
  await card('Circuit Analysis Lab').getByText(/You settled on .* A different date has been read since/).waitFor();
  check('a new date from the overruled source is raised again', true);

  await card('Circuit Analysis Lab').getByRole('button', { name: 'Set the date myself' }).click();
  const iso = new Date();
  iso.setDate(iso.getDate() + 9);
  await panel.getByLabel('Date', { exact: true }).fill(new Intl.DateTimeFormat('en-CA').format(iso));
  await panel.getByLabel('Time (optional)').fill('17:00');
  await panel.getByRole('button', { name: 'Save date' }).click();
  await card('Circuit Analysis Lab').waitFor({ state: 'detached' });
  await read(LIST);
  await read(SYLLABUS);
  const own = await lab();
  check('a date the student set survives rescans', own.due.raw === 'Set by you' && own.due.confidence === 'confirmed');
  check('the dates the course gave are still on record',
    ['assignment-page', 'content', 'student'].every((source) => own.deadlineReadings.some((entry) => entry.source === source)));

  course.essay = 17;
  await read(LIST);
  const moved = card('Comparative Essay Plan');
  await moved.getByText('The assignment list moved this date 3 days earlier.').waitFor();
  const change = await moved.getByRole('list', { name: 'Before and after' }).innerText();
  check('a moved deadline shows the old date and the new one', change.includes(shown(20)) && change.includes(shown(17)));
  check('and when it was noticed', /Noticed (just now|\dm ago)/.test(await moved.innerText()));
  await moved.scrollIntoViewIfNeeded();
  await capture('deadline-moved');

  if (process.env.MOTION_AXE_PATH) {
    await panel.evaluate(readFileSync(process.env.MOTION_AXE_PATH, 'utf8'));
    for (const colorScheme of ['light', 'dark']) {
      await panel.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
      await panel.waitForTimeout(200);
      const violations = await panel.evaluate(async () => (await axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa', 'best-practice'] },
      })).violations.map((item) => ({ id: item.id, nodes: item.nodes.map((node) => node.target) })));
      check(`${colorScheme} deadline review has no axe violations`, violations.length === 0 || (console.log(JSON.stringify(violations)), false));
    }
  }
  for (const width of [390, 320, 180]) {
    await panel.setViewportSize({ width, height: 900 });
    check(`the deadline review reflows at ${width}px`,
      await panel.evaluate(() => document.querySelector('main').scrollWidth <= innerWidth && document.documentElement.scrollWidth <= innerWidth));
  }
  await panel.setViewportSize({ width: 390, height: 1000 });

  await panel.reload();
  await moved.getByRole('button', { name: /Got it/ }).click();
  await moved.waitFor({ state: 'detached' });
  await read(LIST);
  check('an acknowledged move stays acknowledged', (await panel.getByText(/Check these dates/).count()) === 0);
  check('the panel raises no uncaught errors', errors.length === 0 || (console.log(errors), false));
  console.log(`${checks}/${checks} deadline evidence checks passed`);
} finally {
  await context.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
