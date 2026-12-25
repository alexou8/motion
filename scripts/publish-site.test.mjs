import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { planTree } from './publish-site.mjs';

const build = [
  'index.html',
  '404.html',
  'privacy.html',
  'privacy.md',
  'site.css',
  '.nojekyll',
  'demo-assets/new.js',
].map((path) => ({ path, sha: `sha-${path}` }));

test('publishes every built file', () => {
  assert.deepEqual(
    planTree(build, []).map(({ path, sha }) => ({ path, sha })),
    build,
  );
});

test('removes only stale hashed demo assets', () => {
  const removed = planTree(build, [
    'privacy.html',
    'assets/motion-mark.svg',
    'someone-elses-file.txt',
    'demo-assets/old.js',
    'demo-assets/new.js',
  ]).filter((entry) => entry.sha === null);
  assert.deepEqual(
    removed.map((entry) => entry.path),
    ['demo-assets/old.js'],
  );
});

test('refuses a build without the privacy policy', () => {
  assert.throws(
    () => planTree(build.filter((file) => file.path !== 'privacy.html'), []),
    /incomplete: privacy\.html/,
  );
});

test('refuses to run without the explicit flag', () => {
  const run = spawnSync(process.execPath, ['scripts/publish-site.mjs'], { encoding: 'utf8' });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /explicit --publish flag/);
});
