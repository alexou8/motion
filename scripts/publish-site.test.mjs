import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { planTree, release } from './publish-site.mjs';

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

/** A GitHub that stores one tree and can refuse a call once. */
function fakeGitHub({ pages = null, failOnce = null } = {}) {
  const state = { head: null, tree: null, pages, latest: null, calls: [] };
  const api = async (path, method = 'GET', body) => {
    const call = `${method} ${path}`;
    state.calls.push(call);
    if (call === failOnce) {
      failOnce = null;
      throw Object.assign(new Error('gh failed'), { stderr: 'HTTP 502' });
    }
    if (call === 'POST git/blobs') return { sha: `blob-${body.content}` };
    if (call === 'POST git/trees') return { sha: `tree-${body.tree.filter((entry) => entry.sha).map((entry) => entry.sha).join()}` };
    if (call === 'POST git/commits') return { sha: `commit-${(state.next = body.tree)}` };
    if (call === 'POST git/refs' || call.startsWith('PATCH git/refs')) {
      state.head = body.sha;
      state.tree = state.next;
      return {};
    }
    if (call === 'POST pages') return (state.pages = { source: body.source });
    if (call === 'POST pages/builds') return (state.latest = { commit: state.head, status: 'queued' });
    if (path.startsWith('git/commits/')) return { tree: { sha: state.tree } };
    if (path.startsWith('git/trees/')) return { tree: [] };
    throw new Error(`Unexpected call: ${call}`);
  };
  const optional = async (path) =>
    path === 'pages' ? state.pages
    : path === 'pages/builds/latest' ? state.latest
    : state.head && { object: { sha: state.head } };
  return { state, api, optional };
}
const contents = build.map(({ path }) => ({ path, content: path }));
const branch = { source: { branch: 'gh-pages', path: '/' } };

for (const [name, pages, failOnce] of [
  ['configuring Pages', null, 'POST pages'],
  ['asking for a build', branch, 'POST pages/builds'],
])
  test(`finishes the deployment on a retry after ${name} failed`, async () => {
    const github = fakeGitHub({ pages, failOnce });
    await assert.rejects(release(contents, github), /gh failed/);
    const { head } = github.state;
    assert.ok(head, 'the branch was already updated');

    github.state.calls = [];
    const retried = await release(contents, github);
    assert.equal(retried.committed, false);
    assert.equal(retried.head, head);
    assert.ok(github.state.calls.includes(failOnce));
    assert.ok(!github.state.calls.includes('POST git/commits'));
  });

test('asks for nothing when this commit is already built, and again when its build failed', async () => {
  const github = fakeGitHub({ pages: branch });
  assert.equal((await release(contents, github)).deployment, 'requested');
  github.state.latest.status = 'built';
  assert.deepEqual(await release(contents, github), { head: github.state.head, committed: false, deployment: 'built' });
  github.state.latest.status = 'errored';
  assert.equal((await release(contents, github)).deployment, 'requested');
});

test('leaves a different Pages setup alone', async () => {
  const github = fakeGitHub({ pages: { source: { branch: 'main', path: '/docs' } } });
  await assert.rejects(release(contents, github), /configuration differs/);
  assert.deepEqual(github.state.calls, []);
});

test('refuses to run without the explicit flag', () => {
  const run = spawnSync(process.execPath, ['scripts/publish-site.mjs'], { encoding: 'utf8' });
  assert.notEqual(run.status, 0);
  assert.match(run.stderr, /explicit --publish flag/);
});
