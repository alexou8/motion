/** Drives the built web demo as a visitor would. The course is synthetic and all external networking is refused. */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { chromium } from 'playwright';
import { serveSite } from './siteServer.mjs';

const site = await serveSite();
const browser = await chromium.launch({
  executablePath:
    process.env.MOTION_CHROME ??
    (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined),
});
let checks = 0;
const check = (label, condition) => {
  assert.ok(condition, label);
  checks += 1;
  console.log(`PASS ${label}`);
};

/**
 * The demo dates its course from the visitor's clock, so the checks fix one:
 * the time zone and the day, which decides whether the zone is on summer time.
 */
const WINTER = '2027-01-12T15:00:00Z';
const SUMMER = '2027-06-15T15:00:00Z';

async function open({ now = WINTER, ...options }) {
  const context = await browser.newContext({ timezoneId: 'America/Toronto', ...options });
  await context.clock.setSystemTime(now);
  const page = await context.newPage();
  const problems = [];
  const requests = [];
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => message.type() === 'error' && problems.push(message.text()));
  page.on('request', (request) => requests.push(request.url()));
  await page.goto(site.url);
  const panel = page.frameLocator('#panel iframe');
  await panel.getByRole('button', { name: 'Read this page' }).waitFor();
  const step = (index) => page.locator('#steps > li').nth(index);
  const run = async (index) => {
    if ((await step(index).locator('.step-title').getAttribute('aria-expanded')) !== 'true')
      await step(index).locator('.step-title').click();
    await step(index).locator('.step-run').click();
    await step(index).locator('.step-state', { hasText: 'Done' }).waitFor();
    await page.waitForFunction(() => !document.querySelector('.step-run').disabled);
  };
  const shown = () => page.frameLocator('#pages iframe:not(.is-hidden)');
  return { context, page, panel, problems, requests, step, run, shown };
}

const highlighted = (page) =>
  page.evaluate(() => {
    const view = document.querySelector('#pages iframe:not(.is-hidden)').contentWindow;
    return [...(view.CSS.highlights.get('motion-source') ?? [])].map(String).join('');
  });

/**
 * What of the first step a visitor can see in the window as it is: each part
 * is inside the viewport and its frame, and not under the panel's own tabs.
 */
const clipped = (page) =>
  page.evaluate(() => {
    const seen = (frame, node) => {
      const outer = frame.getBoundingClientRect();
      const box = node.getBoundingClientRect();
      const view = node.ownerDocument;
      const [top, bottom] = [outer.top + box.top, outer.top + box.bottom];
      const inside = box.height > 0 && box.top >= 0 && box.bottom <= frame.clientHeight && box.left >= 0 && box.right <= frame.clientWidth
        && top >= 0 && bottom <= window.innerHeight;
      // The element itself, not something drawn over it, is at each of its edges.
      return inside && [box.top + 2, box.bottom - 2].every((y) => node.contains(view.elementFromPoint(box.left + box.width / 2, y))
        || node.contains(view.elementFromPoint(box.left + 4, y)));
    };
    const panel = document.querySelector('#panel iframe');
    const course = document.querySelector('#pages iframe:not(.is-hidden)');
    const all = (root, selector, text) => [...root.querySelectorAll(selector)].filter((node) => text.test(node.textContent));
    const parts = {
      'the panel\u2019s own tabs': [panel, panel.contentDocument.querySelector('header')],
      'the section heading': [panel, all(panel.contentDocument, 'h3', /^Check these dates/)[0]],
      'the assignment': [panel, all(panel.contentDocument, 'h4', /^Site Survey Report$/)[0]],
      'what is wrong': [panel, all(panel.contentDocument, 'li p', /disagree by/)[0]],
      'the syllabus date': [panel, all(panel.contentDocument, '[aria-label="What each source says"] > li', /The syllabus/)[0]],
      'the assignment list date': [panel, all(panel.contentDocument, '[aria-label="What each source says"] > li', /The assignment list/)[0]],
      'the syllabus row': [course, all(course.contentDocument, 'tr', /Site Survey Report/)[0]],
    };
    return Object.entries(parts).filter(([, [frame, node]]) => !node || !seen(frame, node)).map(([name]) => name);
  });

try {
  {
    const { context, page, panel, problems, requests, step, run, shown } = await open({
      viewport: { width: 1440, height: 1000 },
    });
    check('the page leads with what Motion notices', /contradicts itself or a deadline moves/.test(await page.locator('h1').innerText()) && (await page.title()).includes('contradicts itself'));
    check('a wide page shows every step', (await page.locator('#steps > li:visible').count()) === 6);
    check('nothing is ticked before it happens', (await page.locator('.is-done').count()) === 0);
    const started = Date.now();

    await run(0);
    const card = panel.getByRole('listitem').filter({ has: panel.getByRole('heading', { name: 'Site Survey Report', level: 4 }) });
    check('the first step is a syllabus that contradicts the assignment list', await card.getByText('The syllabus and the assignment list disagree by 43 hours.').isVisible());
    check('a wide window shows both dates and the syllabus row, none of them cut off', (assert.deepEqual(await clipped(page), []), true));
    const sides = await card.getByRole('list', { name: 'What each source says' }).innerText();
    check('both wordings are shown', /Site Survey Report \| Due: .* 11:59 PM/.test(sides) && /Due on .* 11:59 PM UTC/.test(sides));

    await run(1);
    const moved = panel.getByRole('listitem').filter({ has: panel.getByRole('heading', { name: 'Sampling Plan', level: 4 }) });
    check('a moved deadline keeps the old date beside the new one', await moved.getByText('The assignment list moved this date 3 days earlier.').isVisible() && (await moved.locator('del').count()) === 1);
    await moved.getByRole('button', { name: /Got it/ }).click();
    await moved.waitFor({ state: 'hidden' });
    await card.getByRole('button', { name: /Use this date.*the assignment list/ }).click();
    await card.waitFor({ state: 'hidden' });
    check('answers settle both', (await panel.getByText(/Check these dates/).count()) === 0);

    await run(2);
    const receipt = panel.locator('details[open]', { hasText: 'How Motion read this date' });
    check('a deadline shows the page’s own words', /Due on .* 11:59 PM/.test(await receipt.innerText()));
    check('a deadline shows its confidence', /High, but the page gave no time zone/.test(await receipt.innerText()));
    check('a date without a zone asks for review', await panel.getByText('Needs review', { exact: true }).isVisible());

    await run(3);
    const sources = panel.locator('a[href*=":~:text="]', { hasText: 'Find in' });
    check('the checklist has every stated requirement', (await sources.count()) >= 6);
    check(
      'the first item highlights its sentence',
      (await highlighted(page)) === 'Describe the site and explain why it suits a field survey.',
    );
    await sources.nth(3).click();
    await page.waitForTimeout(100);
    check('another item highlights a different sentence', (await highlighted(page)) === 'Compare your two visits in a single table.');

    await run(4);
    const dialog = panel.getByRole('dialog');
    check('submitting stops at an approval', /Submit the assignment/.test(await dialog.innerText()));
    check('the approval names the button and shows what the form holds now', /Target: “Submit”/.test(await dialog.innerText()) && /^comments\s+Empty$/m.test(await dialog.getByRole('region', { name: 'What it sends' }).innerText()));
    check('the approval names the exact page', /folder_submit_files\.d2l\?ou=101&db=11/.test(await dialog.innerText()));
    check('assistant replies are labelled as scripted', await panel.getByText(/Scripted demo reply \(no AI is running\)/).first().isVisible());
    const [box, frame] = [
      await dialog.getByRole('button', { name: 'Confirm' }).boundingBox(),
      await page.locator('#panel iframe').boundingBox(),
    ];
    check('Confirm is inside the panel', box.x + box.width <= frame.x + frame.width);
    check('the whole target address is readable', await dialog.getByText(/^Target:/).evaluate((line) => line.scrollWidth <= line.clientWidth));
    check('nothing is submitted while Motion waits', (await shown().locator('#submission-result').innerText()) === '');
    await dialog.getByRole('button', { name: 'Decline' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.waitForTimeout(500);
    check('declining submits nothing', (await shown().locator('#submission-result').innerText()) === '');

    await run(4);
    await panel.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
    await shown().getByText('Simulated submission received').waitFor();
    check('a new approval submits exactly once', (await page.evaluate(() => window.motionDemoBrowser.submissions)) === 1);

    await run(5);
    check('the panel stands back inside a quiz', await panel.getByText('Motion is standing back').isVisible());
    check('the quiz offers no composer', (await panel.locator('textarea').count()) === 0);
    check('the worker’s refusal is shown word for word', /Motion will not act inside this active assessment/.test(await page.locator('#status').innerText()));
    check('all six steps finish within a minute', Date.now() - started < 60_000 && (await step(5).locator('.step-state').innerText()) === 'Done');

    check('every request stayed on the site', requests.every((url) => url.startsWith(site.url)));
    const count = requests.length;
    await page.locator('#restart').click();
    await page.waitForFunction(() => document.querySelectorAll('.is-done').length === 0);
    await panel.getByRole('button', { name: 'Read this page' }).waitFor();
    check('a restart forgets everything', (await panel.getByText('Site Survey Report').count()) === 0);
    check('a restart only reloads the site’s own files', requests.slice(count).every((url) => url.startsWith(site.url)));

    // Two runs from days ago: one still open somewhere, which holds its lock, and one finished.
    const [open_, finished] = await page.evaluate(async () => {
      const started = (Date.now() - 3 * 86_400_000).toString(36);
      const runs = [`${started}-aaaaaaaa`, `${started}-bbbbbbbb`];
      for (const run of runs)
        await new Promise((resolve) => {
          const request = indexedDB.open(`motion-demo-${run}-motion`);
          request.onsuccess = () => resolve(request.result.close());
        });
      await new Promise((resolve) => {
        void navigator.locks.request(`motion-demo-run-${runs[0]}`, () => (resolve(), new Promise(() => {})));
      });
      return runs.map((run) => `motion-demo-${run}-motion`);
    });
    const second = await context.newPage();
    await second.goto(site.url);
    await second.waitForFunction(async (name) => !(await indexedDB.databases()).some((entry) => entry.name === name), finished);
    const left = await second.evaluate(async () => (await indexedDB.databases()).map(({ name }) => name));
    check('a new run removes a finished run’s data and leaves an open one alone', left.includes(open_));
    await second.close();
    assert.deepEqual(problems, []);
    check('no page errors or policy violations', problems.length === 0);
    await context.close();
  }

  {
    const { context, page, problems, run, panel } = await open({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
      colorScheme: 'dark',
    });
    const overflow = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    check('390px has no sideways scroll', (await overflow()) <= 0);
    const visibleSteps = () => page.locator('#steps > li:visible').count();
    check('390px starts with the first step alone', (await visibleSteps()) === 1);
    await page.locator('#all-steps').click();
    check('the other steps are one press away', (await visibleSteps()) === 6);
    await page.locator('#all-steps').click();
    const bottomOf = (selector) => page.locator(selector).evaluate((node) => node.getBoundingClientRect().bottom);
    const topOf = (selector) => page.locator(selector).evaluate((node) => node.getBoundingClientRect().top);
    check('390px puts the running window right below the first action', (await topOf('.window')) - (await bottomOf('.is-current .step-run')) < 120);
    await run(0);
    check('390px shows both dates and the syllabus row together, none of them cut off', (assert.deepEqual(await clipped(page), []), true));
    for (const _ of [1, 2, 3, 4, 5]) {
      await page.locator('#next').click();
      await page.waitForFunction(() => !document.querySelector('#next').disabled);
    }
    check('the next button walks the remaining steps', (await page.locator('.is-done').count()) === 6);
    check('390px still has no sideways scroll', (await overflow()) <= 0);
    check('the panel is usable at 390px', await panel.getByText('Motion is standing back').isVisible());
    assert.deepEqual(problems, []);
    await context.close();
  }

  {
    // The syllabus names no zone and the list says UTC, so summer time moves them an hour further apart.
    const { context, panel, run } = await open({ now: SUMMER, viewport: { width: 1440, height: 1000 } });
    await run(0);
    check('the difference follows summer time', await panel.getByText('The syllabus and the assignment list disagree by 44 hours.').isVisible());
    await context.close();
  }

  // Smaller windows: a laptop, and a phone with its browser bars showing.
  for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 664 }]) {
    const { context, page, run } = await open({ viewport });
    await run(0);
    check(`${viewport.width} by ${viewport.height} shows the first step whole`, (assert.deepEqual(await clipped(page), []), true));
    await context.close();
  }

  {
    const page = await browser.newPage();
    await page.goto(`${site.url}privacy.html`);
    check('the privacy policy is still at its own address', (await page.locator('h1').innerText()) === 'Privacy policy');
    const missing = await page.goto(`${site.url}no/such/page`);
    check('a missing page says so and links home', missing.status() === 404 && (await page.getByRole('link', { name: 'Motion demo' }).getAttribute('href')) === '/motion/');
  }
  console.log(`Site demo passed (${checks} checks).`);
} finally {
  await browser.close();
  site.close();
}
