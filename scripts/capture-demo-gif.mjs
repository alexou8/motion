/**
 * Records docs/demo.gif from the built web demo: `npm run build:site` first,
 * then `node scripts/capture-demo-gif.mjs`. Needs ffmpeg on PATH.
 *
 * Every frame is a screenshot of the running demo. The only additions are the
 * caption strip and the ring that shows where the pointer is.
 */
import { execFileSync } from 'node:child_process';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { serveSite } from '../test/e2e/siteServer.mjs';

const OUTPUT = 'docs/demo.gif';
const MAX_BYTES = 4 * 1024 * 1024;
const site = await serveSite(3303);
const frames = await mkdtemp(join(tmpdir(), 'motion-demo-gif-'));
const browser = await chromium.launch();
const shots = [];

try {
  const page = await browser.newPage({ viewport: { width: 868, height: 900 }, colorScheme: 'light' });
  await page.goto(site.url);
  const panel = page.frameLocator('#panel iframe');
  await panel.getByRole('button', { name: 'Read this page' }).waitFor();
  await page.evaluate(() => {
    const strip = Object.assign(document.createElement('p'), { id: 'caption' });
    Object.assign(strip.style, {
      margin: '0',
      padding: '12px 16px',
      font: '600 18px/1.4 var(--font-sans)',
      background: 'var(--color-signal)',
      color: 'var(--color-on-signal)',
    });
    document.querySelector('.window').prepend(strip);
    const ring = Object.assign(document.createElement('div'), { id: 'ring', hidden: true });
    Object.assign(ring.style, {
      position: 'fixed',
      width: '34px',
      height: '34px',
      margin: '-17px 0 0 -17px',
      border: '3px solid #f2a900',
      borderRadius: '50%',
      background: 'rgb(242 169 0 / 25%)',
      pointerEvents: 'none',
      zIndex: '99',
    });
    document.body.append(ring);
  });

  const caption = (text) => page.evaluate((value) => (document.querySelector('#caption').textContent = value), text);
  const shoot = async (seconds) => {
    const path = join(frames, `${String(shots.length).padStart(2, '0')}.png`);
    await page.locator('.window').screenshot({ path });
    shots.push({ path, seconds });
  };
  const click = async (target, seconds = 0.7) => {
    await target.evaluate((element) => element.scrollIntoView({ block: 'center' }));
    await page.locator('.window').scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    await page.evaluate(({ x, y }) => {
      const ring = document.querySelector('#ring');
      ring.style.left = `${x}px`;
      ring.style.top = `${y}px`;
      ring.hidden = false;
    }, { x: box.x + Math.min(box.width / 2, 90), y: box.y + box.height / 2 });
    await shoot(seconds);
    await target.click();
    await page.evaluate(() => (document.querySelector('#ring').hidden = true));
  };
  const guide = async (index) => {
    await page.evaluate((step) => document.querySelectorAll('.step-run')[step].click(), index);
    await page.waitForFunction(() => !document.querySelector('.step-run').disabled);
    await page.locator('.window').scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
  };

  await caption('Motion reads the course page you are on');
  await click(panel.getByRole('button', { name: 'Read this page' }), 1.2);
  const receipt = panel.locator('summary', { hasText: 'How Motion read this date' }).first();
  await receipt.waitFor();
  await caption('Every deadline keeps the words it came from');
  await click(receipt, 1.3);
  await shoot(2.2);

  await caption('Instructions become a checklist');
  await guide(1);
  const item = panel.locator('a[href*=":~:text="]', { hasText: 'Find in' }).nth(3);
  await click(item, 1.3);
  await page.waitForTimeout(500);
  await caption('Each item points to its sentence on the page');
  await shoot(2.3);

  await caption('Submitting stops for your approval, every time');
  await guide(2);
  await shoot(3.7);

  await writeFile(
    join(frames, 'list.txt'),
    shots
      .map(({ path, seconds }) => `file '${path.replaceAll('\\', '/')}'\nduration ${seconds}`)
      .join('\n'),
  );
  execFileSync(
    'ffmpeg',
    ['-y', '-v', 'error', '-f', 'concat', '-safe', '0', '-i', join(frames, 'list.txt'), '-filter_complex',
      'fps=10,scale=800:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=full[p];[b][p]paletteuse=dither=none:diff_mode=rectangle',
      OUTPUT],
    { stdio: 'inherit' },
  );
  const { size } = await stat(OUTPUT);
  if (size > MAX_BYTES) throw new Error(`${OUTPUT} is ${size} bytes, over the 4 MB limit.`);
  console.log(`Wrote ${OUTPUT}: ${shots.length} scenes, ${(size / 1024).toFixed(0)} KB.`);
} finally {
  await browser.close();
  site.close();
  await rm(frames, { recursive: true, force: true });
}
