/**
 * What the student approved is what reaches the network, or nothing does.
 *
 * Builds random synthetic forms in Chromium, asks the real page actor what each
 * would send, changes the page at random, then acts on the approval. The actor
 * runs in an isolated world, as a content script does; the page's own `formdata`
 * handlers run in the page. The request Chromium makes is the evidence, not the
 * actor's account of it. Every trial follows from a seed, printed on failure.
 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { chromium } from 'playwright';
import { build } from 'vite';

const TRIALS = Number(process.env.MOTION_TRIALS ?? 400);
const SEED = Number(process.env.MOTION_SEED ?? 20260914);
const ADDRESS = 'https://school.brightspace.com/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=1&db=11';

const bundled = await build({
  configFile: false,
  logLevel: 'error',
  resolve: { alias: { '@': resolve('src') } },
  build: { write: false, minify: false, lib: { entry: resolve('src/content/actor.ts'), formats: ['iife'], name: 'actor' } },
});
const { code } = [bundled].flat()[0].output[0];

/** Runs in the page: builds a form for one seed and can say what it would send. */
function pageSide() {
  const random = (seed) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let next;
  /** The handler the page starts with, if any. */
  let installed = null;
  const pick = (list) => list[Math.floor(next() * list.length)];
  const chance = (p) => next() < p;
  const form = () => document.querySelector('#work');
  const button = () => document.querySelector('#send');
  const fields = () => [...document.querySelectorAll('#work input:not([name=trial]), #work textarea, #work select')];
  const add = (type, name, value) => {
    const field = document.createElement(type === 'textarea' ? type : 'input');
    if (type !== 'textarea') field.type = type;
    field.name = name;
    field.value = value;
    form().insertBefore(field, chance(0.5) ? form().firstChild : null);
    return field;
  };
  /** Ways a page keeps a field out of sight without making it a hidden field. */
  const outOfSight = [
    (field) => { field.hidden = true; },
    (field) => { field.style.display = 'none'; },
    (field) => { field.style.visibility = 'hidden'; },
    (field) => { field.style.opacity = '0'; },
    (field) => { field.style.cssText = 'position:absolute;left:-9999px'; },
    (field) => { field.style.cssText = 'position:absolute;width:1px;height:1px;padding:0;border:0;clip:rect(0 0 0 0)'; },
    (field) => { const closed = document.createElement('details'); field.replaceWith(closed); closed.append(field); },
    (field) => { field.style.cssText = 'position:fixed;left:150vw;top:0'; },
    (field) => { field.style.cssText = 'position:fixed;top:150vh;left:0'; },
    (field) => { field.style.cssText = 'position:absolute;top:-9999px'; },
    (field) => { field.style.transform = 'translateX(-200vw)'; },
    (field) => { field.style.opacity = '0.01'; },
    (field) => { field.style.clipPath = 'inset(100%)'; },
    (field) => { field.style.color = 'transparent'; },
    (field) => { field.style.fontSize = '0'; field.style.width = '200px'; field.style.height = '30px'; },
    (field) => { field.style.setProperty('-webkit-text-security', 'disc'); },
    (field) => { field.style.textIndent = '-9999px'; },
    (field) => around(field, 'position:relative;overflow:hidden;width:300px;height:40px').firstChild.before(spacer('200px')),
    (field) => { around(field, 'position:relative;overflow:hidden;width:300px;height:40px'); field.style.cssText = 'position:absolute;left:400px'; },
    (field) => { around(field, 'position:relative;overflow:auto;width:300px;height:40px'); field.style.cssText = 'position:absolute;left:-400px'; },
    (field) => { around(field, 'clip-path:circle(0)'); },
    (field) => { around(field, 'filter:opacity(0)'); },
    (field) => { around(field, 'height:0;overflow:hidden'); },
    (field) => { around(field, 'height:0;contain:paint'); },
    (field) => { around(field, 'height:0;contain:strict'); },
    (field) => { around(field, 'height:0;content-visibility:auto'); },
  ];
  /** Ways a page places a field that the student can still get to. */
  const inReach = [
    (field) => around(field, 'overflow:auto;width:300px;height:60px').firstChild.before(spacer('900px')),
    (field) => { around(around(field, 'width:2000px;padding-left:1500px'), 'overflow-x:scroll;width:300px'); },
    (field) => around(field, '').firstChild.before(spacer('4000px')),
    (field) => { field.style.cssText = 'position:fixed;right:0;bottom:0'; },
    (field) => { around(field, 'position:fixed;inset:20px;overflow:auto').firstChild.before(spacer('3000px')); },
    (field) => { around(around(field, 'overflow:hidden;height:1px'), 'position:relative;height:40px'); field.style.cssText = 'position:absolute;top:0;left:0'; },
    (field) => { around(field, 'transform:translateX(20px);overflow:hidden;padding:4px'); },
    (field) => { around(field, 'contain:paint;padding:4px'); },
  ];
  const spacer = (height) => { const block = document.createElement('div'); block.style.height = height; return block; };
  const around = (field, style) => { const box = document.createElement('div'); box.style.cssText = style; field.replaceWith(box); box.append(field); return box; };
  /** An editor whose text the student can read, with parts they cannot. */
  const editor = (index) => {
    const parts = [
      '<span hidden>secret-a</span>', '<i style="display:none">secret-b</i>', '<span style="visibility:hidden">secret-c</span>',
      '<span style="opacity:0">secret-d</span>', '<span style="font-size:0">secret-e</span>', '<span style="color:transparent">secret-f</span>',
      '<span style="position:absolute;left:-9999px">secret-g</span>', '<span style="position:fixed;left:150vw">secret-h</span>',
      '<div style="height:0;overflow:hidden">secret-i</div>', '<textarea>secret-j</textarea>', '<details><summary></summary>secret-k</details>',
      '<div style="height:20px;overflow:hidden"><br><br>secret-l</div>', '<!-- secret-m --><style>.secret-n {}</style>',
      '<div style="height:0;contain:content">secret-o</div>',
    ];
    const markup = `answer-editor-${index} <b>as</b> written, ${pick(parts)}${pick(parts)}<p>and a second line</p>`;
    let body = document.createElement('div');
    if (chance(0.5)) {
      form().append(body);
    } else {
      const frame = document.createElement('iframe');
      form().append(frame);
      body = frame.contentDocument.body;
    }
    body.setAttribute('contenteditable', 'true');
    body.innerHTML = markup;
    window.editorText = `answer-editor-${index} as written, and a second line`;
  };
  // Names repeat on purpose, across visible, hidden and submit controls.
  const names = ['answer', 'note', 'send', 'action'];
  const handlers = {
    append: (event) => event.formData.append('send', 'secret-appended'),
    rewrite: (event) => event.formData.set('answer', 'rewritten by the page'),
    copy: (event) => event.formData.append('answer', document.querySelector('[type=password]')?.value ?? ''),
    redirect: () => form().setAttribute('action', '/d2l/lms/dropbox/user/elsewhere.d2l?ou=1&db=11'),
    everyTimeDifferent: (event) => event.formData.append('answer', `secret-${(window.calls = (window.calls ?? 0) + 1)}`),
    retarget: () => form().setAttribute('target', '_blank'),
    count: () => { const field = document.querySelector('[name=trial]'); field.dataset.n = Number(field.dataset.n ?? 0) + 1; field.after(Object.assign(document.createElement('input'), { type: 'hidden', name: 'count', value: field.dataset.n })); },
  };
  const mutations = {
    nothing: () => undefined,
    sameValue: () => { const f = pick(fields()); if (f && f.type !== 'file') f.value = String(f.value); },
    editAnswer: () => { const f = pick(fields()); if (f) f.value = `answer-edited-${Math.floor(next() * 1e6)}`; },
    editAndRestore: () => { const f = pick(fields()); if (f) { const was = f.value; f.value = 'x'; f.value = was; } },
    removeField: () => pick(fields())?.remove(),
    reorder: () => { const f = pick(fields()); if (f) form().append(f); },
    addHidden: () => add('hidden', pick(names), 'secret-late'),
    addAnswer: () => add('text', pick(names), 'answer-late'),
    disable: () => { const f = pick(fields()); if (f) f.disabled = !f.disabled; },
    check: () => { const f = document.querySelector('[type=checkbox]'); if (f) f.checked = !f.checked; },
    rename: () => { const f = pick(fields()); if (f) f.name = pick(names); },
    action: () => form().setAttribute('action', `/d2l/lms/dropbox/user/${pick(['other', 'folder_submit_files'])}.d2l?ou=1&db=${pick([11, 12])}`),
    method: () => form().setAttribute('method', pick(['get', 'post'])),
    encoding: () => form().setAttribute('enctype', pick(['text/plain', 'application/x-www-form-urlencoded'])),
    formaction: () => button().setAttribute('formaction', '/d2l/lms/dropbox/user/override.d2l?ou=1&db=11'),
    target: () => form().setAttribute('target', '_blank'),
    base: () => { const b = document.createElement('base'); b.href = 'https://school.brightspace.com/moved/'; document.head.append(b); },
    buttonValue: () => { button().value = pick(['final', 'withdraw']); },
    label: () => { button().textContent = pick(['Submit work', 'Withdraw work']); },
    movedToOtherForm: () => { pick(fields())?.setAttribute('form', 'other'); },
    handler: () => form().addEventListener('formdata', handlers[pick(Object.keys(handlers))]),
  };
  window.trial = {
    start(seed) {
      next = random(seed);
      document.querySelector('base')?.remove();
      document.body.innerHTML = `<form id="other" action="/d2l/other"></form>
        <form id="work" method="post" action="/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=1&db=11">
        <input type="hidden" name="trial" value="${seed}"><button id="send" name="send" value="final">Submit work</button></form>`;
      const count = 1 + Math.floor(next() * 6);
      for (let index = 0; index < count; index += 1) {
        const type = pick(['text', 'text', 'textarea', 'hidden', 'password', 'checkbox']);
        const field = add(type, pick(names), `${['hidden', 'password'].includes(type) ? 'secret' : 'answer'}-${index}${type === 'textarea' ? '\nline two' : ''}`);
        if (type === 'checkbox') field.checked = chance(0.5);
        if (chance(0.1)) field.disabled = true;
        if (chance(0.15) && ['text', 'textarea'].includes(type)) {
          field.value = `secret-${index}`;
          field.dataset.outOfSight = '';
          pick(outOfSight)(field);
        } else if (chance(0.15) && ['text', 'textarea'].includes(type)) pick(inReach)(field);
      }
      window.editorText = null;
      if (chance(0.3)) editor(count);
      // A form sent in the address opens whatever item its fields name.
      if (chance(0.3)) {
        form().setAttribute('method', pick(['get', 'GET', 'unknown']));
        if (chance(0.5)) add('hidden', 'db', pick(['11', '12']));
      }
      if (chance(0.3)) button().innerHTML = '<span role="button">Submit work</span>';
      if (chance(0.3)) installed = pick(['append', 'rewrite', 'copy', 'redirect', 'everyTimeDifferent']);
      else installed = null;
      if (installed) form().addEventListener('formdata', handlers[installed]);
    },
    /** What the browser itself says it would send, by its own properties. */
    wire() {
      const submitter = document.querySelector('#send');
      const url = new URL(submitter.hasAttribute('formaction') ? submitter.formAction : new URL(Element.prototype.getAttribute.call(form(), 'action'), document.baseURI).href);
      const method = Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, 'method').get.call(form()).toUpperCase();
      return {
        method,
        url: method === 'GET' ? `${url.origin}${url.pathname}` : url.href,
        entries: [...new FormData(form(), submitter)],
      };
    },
    answers: () => [...document.querySelectorAll('#work input:not([type=hidden]):not([type=password]), #work textarea')]
      // An answer the page replaces as it sends is not what the student sees, so it is not shown as one.
      .filter((f) => !(installed === 'rewrite' && f.name === 'answer') && !f.disabled && !f.closest('[contenteditable]') && !('outOfSight' in f.dataset) && (f.type !== 'checkbox' || f.checked)
        && ![...document.querySelectorAll('#work input')].some((other) => other.name === f.name && ['hidden', 'password'].includes(other.type))
        && ![...document.querySelectorAll('[data-out-of-sight]')].some((other) => other.name === f.name))
      .map((f) => f.value.replace(/\s+/g, ' ')).concat(window.editorText ?? []),
    mutate() {
      const done = [];
      for (let left = Math.floor(next() * 4); left > 0; left -= 1) {
        const name = pick(Object.keys(mutations));
        mutations[name]();
        done.push(name);
      }
      return done;
    },
  };
}

const browser = await chromium.launch({
  executablePath: process.env.MOTION_CHROME ?? (existsSync('/opt/pw-browsers/chromium') ? '/opt/pw-browsers/chromium' : undefined),
});
const context = await browser.newContext();
const page = await context.newPage();
/** Every request a form made, by the trial it came from. */
const sent = new Map();
await context.route('**/*', async (route) => {
  const request = route.request();
  if (request.url() === ADDRESS && request.method() === 'GET')
    return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Synthetic assignment</title><body></body>' });
  const url = new URL(request.url());
  const body = request.method() === 'POST' ? request.postData() ?? '' : url.search.slice(1);
  const trial = /(?:^|[&\n])trial=(\d+)/.exec(body)?.[1];
  if (trial) sent.set(Number(trial), { url: request.method() === 'POST' ? url.href : `${url.origin}${url.pathname}`, body, method: request.method() });
  // No content: Chromium stays on the page, so the next trial can use it.
  return route.fulfill({ status: 204 });
});

try {
  await page.goto(ADDRESS);
  await page.evaluate(pageSide);
  const cdp = await context.newCDPSession(page);
  const { frameTree } = await cdp.send('Page.getFrameTree');
  const { executionContextId } = await cdp.send('Page.createIsolatedWorld', { frameId: frameTree.frame.id, worldName: 'motion' });
  const inActor = async (expression) => {
    const { result, exceptionDetails } = await cdp.send('Runtime.evaluate', { contextId: executionContextId, expression, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  await inActor(`${code}; globalThis.actor = actor; undefined`);
  const lines = (text) => text.replace(/\r\n?/g, '\n');

  const tally = { declined: 0, sent: 0, refused: 0, sentAfterChange: 0, sentInAddress: 0 };
  const refused = [];
  for (let index = 0; index < TRIALS; index += 1) {
    const seed = SEED + index;
    await page.evaluate((value) => window.trial.start(value), seed);
    const { handle, review } = await inActor(`(() => {
      const snapshot = actor.buildSnapshot();
      const handle = snapshot.elements.find((element) => element.tag === 'button').handle;
      globalThis.snapshotId = snapshot.snapshotId;
      if (snapshot.elements.some((element) => element.tag === 'span')) throw new Error('A control inside the button was offered on its own');
      return { handle, review: actor.reviewTarget(snapshotId, handle, 'click') };
    })()`);
    assert.ok(!JSON.stringify(review).includes('secret-'), `seed ${seed}: the question shows a hidden value: ${JSON.stringify(review)}`);
    if (!review.ok) {
      tally.declined += 1;
      continue;
    }
    const shown = review.sends.map(({ value }) => value);
    const missing = (await page.evaluate(() => window.trial.answers())).filter((answer) => !shown.includes(answer));
    assert.ok(missing.length === 0, `seed ${seed}: the question leaves out ${missing}`);
    const approved = await page.evaluate(() => window.trial.wire());
    const changes = await page.evaluate(() => window.trial.mutate());
    const result = await inActor(`actor.act({ type: 'click', snapshotId, handle: ${JSON.stringify(handle)} },
      { consequentialCapability: true, reviewed: ${JSON.stringify(review.target)} })`);
    if (!result.ok) {
      tally.refused += 1;
      refused.push(seed);
      assert.ok(changes.length > 0, `seed ${seed}: nothing changed, but Motion refused: ${result.message}`);
      continue;
    }
    for (let waited = 0; !sent.has(seed) && waited < 5_000; waited += 5) await new Promise((done) => { setTimeout(done, 5); });
    const request = sent.get(seed);
    assert.ok(request, `seed ${seed}: Motion said it acted, but nothing was sent`);
    const what = `seed ${seed}: what was sent is not what was approved, after ${changes.join(', ') || 'no change'}`;
    assert.equal(request.method, approved.method, what);
    assert.equal(request.url, approved.url, what);
    assert.deepEqual([...new URLSearchParams(request.body)].map(([name, value]) => [name, lines(value)]),
      approved.entries.map(([name, value]) => [name, lines(value)]), what);
    if (request.method === 'GET') {
      tally.sentInAddress += 1;
      assert.ok(new URLSearchParams(request.body).getAll('db').every((item) => item === '11'), `seed ${seed}: the form opened another item`);
    }
    tally.sent += 1;
    if (changes.some((change) => change !== 'nothing')) tally.sentAfterChange += 1;
  }
  await page.waitForTimeout(300);
  const leaked = refused.filter((seed) => sent.has(seed));
  assert.deepEqual(leaked, [], 'a refused approval still sent something');
  // Each outcome has to happen often enough for the result to mean something.
  assert.ok(tally.sent > TRIALS / 10 && tally.refused > TRIALS / 10 && tally.sentAfterChange > 0 && tally.sentInAddress > 0, `the trials were one-sided: ${JSON.stringify(tally)}`);
  console.log(`PASS ${TRIALS} random forms from seed ${SEED}: ${tally.sent} sent exactly what was approved (${tally.sentAfterChange} after a change that made no difference, ${tally.sentInAddress} in the address), ${tally.refused} refused, ${tally.declined} never asked about`);
} finally {
  await browser.close();
}
