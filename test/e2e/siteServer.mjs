import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
};

/** Serves the built site under /motion/, as GitHub Pages does. */
export async function serveSite(port = 3302) {
  const root = resolve(import.meta.dirname, '../../.motion-site');
  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url, 'http://site.test');
    const path = join(root, pathname.replace(/^\/motion\//, '').replace(/^$|\/$/, '$&index.html'));
    try {
      if (!pathname.startsWith('/motion/') || !path.startsWith(root)) throw new Error('outside the site');
      const body = await readFile(path);
      response.writeHead(200, { 'content-type': TYPES[extname(path)] ?? 'text/plain' }).end(body);
    } catch {
      response.writeHead(404, { 'content-type': TYPES['.html'] }).end(await readFile(join(root, '404.html')));
    }
  });
  await new Promise((done) => server.listen(port, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${port}/motion/`, close: () => server.close() };
}
