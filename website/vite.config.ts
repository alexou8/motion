/**
 * Builds the public site: a landing page with the interactive demo.
 *
 * This is a separate Vite project from the extension (`../vite.config.ts`). It
 * has its own root, output directory and entries, and does not load the
 * extension bundler. `scripts/store-package.mjs` rejects any extension package
 * that contains the demo's marker host.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/** The only edit made to Motion's source for the demo. */
export const SUBSTITUTIONS = [
  {
    // A frame cannot be on the synthetic host, so the content script is told.
    files: ['src/content/actor.ts', 'src/content/content-script.ts', 'src/content/observer.ts'],
    from: /\bwindow\.location\b/g,
    to: 'globalThis.__MOTION_DEMO_LOCATION__',
  },
] as const;

export function substitute(path: string, code: string): string {
  let result = code;
  for (const { files, from, to } of SUBSTITUTIONS) {
    if (!(files as readonly string[]).includes(path)) continue;
    const next = result.replace(from, to);
    if (next === result) throw new Error(`Demo substitution no longer matches ${path}.`);
    result = next;
  }
  return result;
}

function demoSubstitutions(): Plugin {
  const root = at('../').replaceAll('\\', '/');
  const pending = new Set<string>(SUBSTITUTIONS.flatMap(({ files }) => files));
  return {
    name: 'motion-demo-substitutions',
    enforce: 'pre',
    transform(code, id) {
      const path = id.replaceAll('\\', '/').split('?')[0]!.replace(root, '');
      if (!pending.has(path)) return null;
      const result = substitute(path, code);
      if (this.meta.watchMode === false) pending.delete(path);
      return { code: result, map: null };
    },
    buildEnd(error) {
      if (!error && !this.meta.watchMode && pending.size > 0)
        this.error(`Demo substitutions never ran for: ${[...pending].join(', ')}`);
    },
  };
}

/**
 * The adapter's list of hosts, replaced by one that also has the synthetic
 * host. Only the adapter's own import is redirected, so `demo/hosts.ts` can
 * still read the real list.
 */
export const HOSTS_MODULE = { find: /^\.\/d2lHosts$/, replacement: at('./demo/hosts.ts') };

/** Hash of the one inline style Motion adds to a page (its on-page pointer). */
function pointerStyleHash(): string {
  const source = readFileSync(at('../src/content/presence.ts'), 'utf8').replaceAll('\r\n', '\n');
  const css = /style\.textContent = `([^`$]*)`/.exec(source)?.[1];
  if (!css) throw new Error('The on-page pointer style moved. Update the demo policy.');
  return `'sha256-${createHash('sha256').update(css).digest('base64')}'`;
}

export function contentSecurityPolicy(page: string): string {
  const directives: Record<string, string> = {
    'default-src': "'none'",
    'script-src': "'self'",
    'style-src': page.endsWith('course.html') ? `'self' ${pointerStyleHash()}` : "'self'",
    'font-src': "'self'",
    'img-src': "'self'",
    'connect-src': "'none'",
    'base-uri': "'none'",
    'form-action': "'none'",
    ...(page.endsWith('website/index.html') ? { 'frame-src': "'self'" } : {}),
    ...(page.endsWith('panel.html') ? { 'worker-src': "'self'" } : {}),
  };
  return Object.entries(directives)
    .map(([name, value]) => `${name} ${value}`)
    .join('; ');
}

function strictPolicy(): Plugin {
  return {
    name: 'motion-site-csp',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler: (_html, { filename }) => [
        {
          tag: 'meta',
          attrs: {
            'http-equiv': 'Content-Security-Policy',
            content: contentSecurityPolicy(filename.replaceAll('\\', '/')),
          },
          injectTo: 'head-prepend',
        },
        { tag: 'meta', attrs: { name: 'referrer', content: 'no-referrer' }, injectTo: 'head-prepend' },
      ],
    },
  };
}

export default defineConfig({
  root: at('./'),
  base: '/motion/',
  publicDir: false,
  plugins: [demoSubstitutions(), react(), strictPolicy()],
  resolve: {
    alias: [
      { find: '@', replacement: at('../src') },
      { find: /^zod$/, replacement: at('../src/core/zodWithoutEval.ts') },
      HOSTS_MODULE,
    ],
  },
  define: { __MOTION_PROVIDER_BASE_URL__: JSON.stringify('') },
  worker: { format: 'es' },
  css: { postcss: at('../') },
  build: {
    target: 'es2022',
    outDir: at('../.motion-site'),
    emptyOutDir: true,
    assetsDir: 'demo-assets',
    assetsInlineLimit: 0,
    modulePreload: false,
    rollupOptions: {
      input: {
        index: at('./index.html'),
        notFound: at('./404.html'),
        panel: at('./demo/panel.html'),
        worker: at('./demo/worker.html'),
        course: at('./demo/course.html'),
      },
    },
  },
  server: { port: 3300, strictPort: true },
  preview: { port: 3301, strictPort: true },
});
