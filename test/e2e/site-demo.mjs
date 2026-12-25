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

async function open(options) {
  const context = await browser.newContext(options);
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

try {
  {
    const { context, page, panel, problems, requests, step, run, shown } = await open({
      viewport: { width: 1440, height: 1000 },
    });
    check('nothing is ticked before it happens', (await page.locator('.is-done').count()) === 0);
    const started = Date.now();

    await run(0);
    const receipt = panel.locator('details[open]', { hasText: 'How Motion read this date' });
    check('a deadline shows the page’s own words', /Due on .* 11:59 PM/.test(await receipt.innerText()));
    check('a deadline shows its confidence', /High, but the page gave no time zone/.test(await receipt.innerText()));
    check('a date without a zone asks for review', await panel.getByText('Needs review', { exact: true }).isVisible());

    await run(1);
    const sources = panel.locator('a[href*=":~:text="]', { hasText: 'Find in' });
    check('the checklist has every stated requirement', (await sources.count()) >= 6);
    check(
      'the first item highlights its sentence',
      (await highlighted(page)) === 'Describe the site and explain why it suits a field survey.',
    );
    await sources.nth(3).click();
    await page.waitForTimeout(100);
    check('another item highlights a different sentence', (await highlighted(page)) === 'Compare your two visits in a single table.');

    await run(2);
    const dialog = panel.getByRole('dialog');
    check('submitting stops at an approval', /Submit assignment/.test(await dialog.innerText()));
    check('the approval names the exact page', /folder_submit_files\.d2l\?ou=101&db=11/.test(await dialog.innerText()));
    check('assistant replies are labelled as scripted', await panel.getByText(/Scripted demo reply \(no AI is running\)/).first().isVisible());
    const [box, frame] = [
      await dialog.getByRole('button', { name: 'Confirm' }).boundingBox(),
      await page.locator('#panel iframe').boundingBox(),
    ];
    check('Confirm is inside the panel', box.x + box.width <= frame.x + frame.width);
    check('nothing is submitted while Motion waits', (await shown().locator('#submission-result').innerText()) === '');
    await dialog.getByRole('button', { name: 'Decline' }).click();
    await dialog.waitFor({ state: 'hidden' });
    await page.waitForTimeout(500);
    check('declining submits nothing', (await shown().locator('#submission-result').innerText()) === '');

    await run(2);
    await panel.getByRole('dialog').getByRole('button', { name: 'Confirm' }).click();
    await shown().getByText('Simulated submission received').waitFor();
    check('a new approval submits exactly once', (await page.evaluate(() => window.motionDemoBrowser.submissions)) === 1);

    await run(3);
    check('the panel stands back inside a quiz', await panel.getByText('Motion is standing back').isVisible());
    check('the quiz offers no composer', (await panel.locator('textarea').count()) === 0);
    check('the worker’s refusal is shown word for word', /Motion will not act inside this active assessment/.test(await page.locator('#status').innerText()));
    check('all four steps finish within a minute', Date.now() - started < 60_000 && (await step(3).locator('.step-state').innerText()) === 'Done');

    check('every request stayed on the site', requests.every((url) => url.startsWith(site.url)));
    const count = requests.length;
    await page.locator('#restart').click();
    await page.waitForFunction(() => document.querySelectorAll('.is-done').length === 0);
    await panel.getByRole('button', { name: 'Read this page' }).waitFor();
    check('a restart forgets everything', (await panel.getByText('Site Survey Report').count()) === 0);
    check('a restart only reloads the site’s own files', requests.slice(count).every((url) => url.startsWith(site.url)));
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
    await run(0);
    for (const _ of [1, 2, 3]) {
      await page.locator('#next').click();
      await page.waitForFunction(() => !document.querySelector('#next').disabled);
    }
    check('the next button walks the remaining steps', (await page.locator('.is-done').count()) === 4);
    check('390px still has no sideways scroll', (await overflow()) <= 0);
    check('the panel is usable at 390px', await panel.getByText('Motion is standing back').isVisible());
    assert.deepEqual(problems, []);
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
