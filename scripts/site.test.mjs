/** Checks the built site (`npm run build:site`) and the wall between it and the extension (`npm run build`). */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { DEMO_MARKER, verifyStorePackage } from './store-package.mjs';

const SITE = '.motion-site';
const version = JSON.parse(readFileSync('package.json', 'utf8')).version;
const read = (path) => readFileSync(join(SITE, path), 'utf8');
const files = readdirSync(SITE, { recursive: true }).map((path) => path.replaceAll('\\', '/'));
const scripts = files.filter((path) => /^demo-assets\/.*\.js$/.test(path));
const pages = ['index.html', '404.html', 'demo/panel.html', 'demo/worker.html', 'demo/course.html'];

const policyOf = (html) =>
  Object.fromEntries(
    /http-equiv="Content-Security-Policy" content="([^"]+)"/
      .exec(html)[1]
      .replaceAll('&#39;', "'")
      .split(';')
      .map((part) => part.trim().split(/\s+(.*)/s).slice(0, 2)),
  );

test('emits the whole site', () => {
  for (const path of [
    ...pages,
    'privacy.html',
    'privacy.md',
    'site.css',
    '.nojekyll',
    'assets/motion-mark.svg',
    'assets/icon-32.png',
    'assets/ibm-plex-sans.woff2',
    'assets/source-serif.woff2',
    'licenses/ibm-plex.txt',
    'licenses/source-serif-4.txt',
    'THIRD_PARTY_NOTICES.txt',
  ])
    assert.ok(files.includes(path), `missing ${path}`);
});

test('keeps the privacy policy a scriptless page with the full source text', () => {
  const html = read('privacy.html');
  assert.equal(
    /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)[1],
    "default-src 'none'; style-src 'self'; font-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'",
  );
  assert.doesNotMatch(html, /<script/i);
  assert.equal(read('privacy.md'), readFileSync('docs/PRIVACY.md', 'utf8'));
});

for (const page of pages) {
  test(`${page} has a strict policy and only local, existing resources`, () => {
    const html = read(page);
    const policy = policyOf(html);
    assert.equal(policy['default-src'], "'none'");
    assert.equal(policy['script-src'], "'self'");
    assert.equal(policy['connect-src'], "'none'");
    assert.equal(policy['base-uri'], "'none'");
    assert.equal(policy['form-action'], "'none'");
    assert.doesNotMatch(JSON.stringify(policy), /unsafe|https?:|\*|data:|blob:/);
    assert.ok(html.indexOf('Content-Security-Policy') < html.search(/<(?:script|link)\b/));
    assert.doesNotMatch(html, /<style|\sstyle=|\son\w+=/i);
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)/i);
    for (const [, url] of html.matchAll(/<(?:script|link|img|iframe)\b[^>]*?\s(?:src|href)="([^"]+)"/g)) {
      assert.match(url, /^\/motion\//);
      assert.ok(existsSync(join(SITE, url.replace('/motion/', ''))), `${url} is missing`);
    }
  });
}

/** Every script a page cannot start without. */
function requiredScripts(page) {
  const found = new Set();
  const visit = (path) => {
    if (found.has(path)) return;
    found.add(path);
    for (const [, name] of read(path).matchAll(/(?:from|import)\s*["']\.\/([^"']+\.js)["']/g))
      visit(`demo-assets/${name}`);
  };
  for (const [, path] of read(page).matchAll(/<script[^>]*src="\/motion\/([^"]+)"/g)) visit(path);
  return [...found];
}

test('no demo page can start without a script the extension gate rejects', () => {
  for (const page of pages.filter((path) => path !== '404.html'))
    assert.ok(
      requiredScripts(page).some((path) => DEMO_MARKER.test(read(path))),
      `${page} has no marked script`,
    );
  assert.ok(
    scripts.some((path) => basename(path).startsWith('adapters-') && DEMO_MARKER.test(read(path))),
    'the adapter with the demo host is not marked',
  );
});

test('no demo code is reachable from the extension', () => {
  verifyStorePackage('dist', version);
  const sources = ['vite.config.ts', ...readdirSync('src', { recursive: true }).map((path) => join('src', path))];
  for (const path of sources.filter((path) => /\.(?:tsx?|html|css)$/.test(path)))
    assert.doesNotMatch(readFileSync(path, 'utf8'), /["'(](?:\.\.\/)*(?:\.\/)?website\//, path);
});

test('the extension gate rejects real demo output', () => {
  const marked = scripts.filter((path) => DEMO_MARKER.test(read(path)));
  const samples = [...marked.map((path) => [path, `assets/${basename(path)}`]), ['demo/course.html', 'demo/course.html']];
  assert.ok(marked.length >= 3);
  for (const [from, to] of samples) {
    const dir = mkdtempSync(join(tmpdir(), 'motion-demo-gate-'));
    try {
      cpSync('dist', dir, { recursive: true });
      mkdirSync(dirname(join(dir, to)), { recursive: true });
      cpSync(join(SITE, from), join(dir, to));
      assert.throws(() => verifyStorePackage(dir, version), /Web demo/, from);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
