import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const repository = 'repos/alexou8/motion';
const site = resolve('.motion-site');
/** The store listing links to these. A build without them must never publish. */
const REQUIRED = ['index.html', '404.html', 'privacy.html', 'privacy.md', 'site.css', '.nojekyll'];
/** Hashed output of the demo build, and the only directory old files are removed from. */
const HASHED = 'demo-assets/';

/**
 * The tree changes that publish `files` over what the branch already has.
 * Unknown files on the branch are left alone.
 */
export function planTree(files, previousPaths) {
  const missing = REQUIRED.filter((path) => !files.some((file) => file.path === path));
  if (missing.length > 0) throw new Error(`The site build is incomplete: ${missing.join(', ')}.`);
  const current = new Set(files.map((file) => file.path));
  return [
    ...files.map(({ path, sha }) => ({ path, mode: '100644', type: 'blob', sha })),
    ...previousPaths
      .filter((path) => path.startsWith(HASHED) && !current.has(path))
      .map((path) => ({ path, mode: '100644', type: 'blob', sha: null })),
  ];
}

/** What GitHub has already done with a commit, by the status of its latest Pages build. */
const HANDLED = new Set(['queued', 'building', 'built']);

/**
 * Brings the branch and the Pages site to this build. Each step checks what is
 * already there, so a run that failed part-way can simply be repeated: files
 * that match skip the commit, never the deployment.
 */
export async function release(files, { api, optional }) {
  const pages = await optional('pages');
  if (pages && (pages.source?.branch !== 'gh-pages' || pages.source?.path !== '/'))
    throw new Error(
      'Existing Pages configuration differs; preserve it and choose a deployment target explicitly.',
    );
  const previous = await optional('git/ref/heads/gh-pages');
  const parent = previous ? await api(`git/commits/${previous.object.sha}`) : null;
  const before = parent ? await api(`git/trees/${parent.tree.sha}?recursive=1`) : { tree: [] };
  if (before.truncated) throw new Error('The gh-pages tree is too large to compare.');

  const blobs = [];
  for (const { path, content } of files) {
    const blob = await api('git/blobs', 'POST', { content, encoding: 'base64' });
    blobs.push({ path, sha: blob.sha });
  }
  const tree = await api('git/trees', 'POST', {
    tree: planTree(
      blobs,
      before.tree.filter((entry) => entry.type === 'blob').map((entry) => entry.path),
    ),
    ...(parent ? { base_tree: parent.tree.sha } : {}),
  });

  let head = previous?.object.sha;
  const committed = tree.sha !== parent?.tree.sha;
  if (committed) {
    const commit = await api('git/commits', 'POST', {
      message: 'Publish Motion site',
      tree: tree.sha,
      parents: previous ? [previous.object.sha] : [],
    });
    head = commit.sha;
    if (previous) await api('git/refs/heads/gh-pages', 'PATCH', { sha: head, force: false });
    else await api('git/refs', 'POST', { ref: 'refs/heads/gh-pages', sha: head });
  }

  if (!pages) {
    await api('pages', 'POST', { source: { branch: 'gh-pages', path: '/' }, build_type: 'legacy' });
    return { head, committed, deployment: 'created' };
  }
  const latest = await optional('pages/builds/latest');
  if (latest?.commit === head && HANDLED.has(latest.status))
    return { head, committed, deployment: latest.status };
  // Ask for the build explicitly: a push made with a workflow token may not start one.
  await api('pages/builds', 'POST', {});
  return { head, committed, deployment: 'requested' };
}

async function publish() {
  const policy = await readFile('docs/PRIVACY.md', 'utf8');
  if ((await readFile(join(site, 'privacy.md'), 'utf8')) !== policy)
    throw new Error('Rebuild the site: policy source changed.');
  const paths = (await readdir(site, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => relative(site, join(entry.parentPath, entry.name)).replaceAll('\\', '/'));

  const temp = await mkdtemp(join(tmpdir(), 'motion-site-publish-'));
  const api = async (path, method = 'GET', body) => {
    const args = ['api', `${repository}/${path}`, '--method', method];
    if (body) {
      const input = join(temp, 'request.json');
      await writeFile(input, JSON.stringify(body));
      args.push('--input', input);
    }
    return JSON.parse(
      execFileSync('gh', args, {
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
    );
  };
  const optional = async (path) => {
    try {
      return await api(path);
    } catch (error) {
      if (String(error.stderr).includes('HTTP 404')) return null;
      throw error;
    }
  };

  try {
    const files = [];
    for (const path of paths)
      files.push({ path, content: (await readFile(join(site, path))).toString('base64') });
    const { head, committed, deployment } = await release(files, { api, optional });
    console.log(
      `${committed ? 'Published the site to' : 'The files already match'} gh-pages (${head}). Pages build: ${deployment}. Verify https://alexou8.github.io/motion/ and https://alexou8.github.io/motion/privacy.html after Pages finishes building.`,
    );
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] !== '--publish')
    throw new Error(
      'Publishing requires the explicit --publish flag. Build and review the site first.',
    );
  await publish();
}
