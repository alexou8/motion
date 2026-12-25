# Public site

The site at <https://alexou8.github.io/motion/> has two parts:

| Address | Content | Source |
| --- | --- | --- |
| `/motion/` | Landing page with the interactive demo | `website/` |
| `/motion/privacy.html` | Privacy policy, linked from the store listing | `docs/PRIVACY.md` |

Keep the policy address stable across releases. `docs/PRIVACY.md` is the
authoritative disclosure. The builder copies its headings, paragraphs and links
without changing them, and the policy page has no scripts. No page has
analytics, cookies, third-party fonts or contact forms. GitHub operates the
hosting under its own privacy policy.

## How the demo works

The demo runs the extension's own code. Each part gets a same-origin frame:

| Frame | Runs |
| --- | --- |
| `demo/worker.html` | `src/background/service-worker.ts` |
| `demo/panel.html` | `src/sidepanel/main.tsx` |
| `demo/course.html`, one per simulated tab | A synthetic course page and `src/content/content-script.ts` |

`website/demo/browser.ts` plays Chrome: tabs, groups, storage, alarms and
message routing. `chromeApi.ts` gives each frame a `chrome` object on top of it.
Messages cross frames as JSON with the sender details Chrome would attach, so
Motion's own sender checks still apply. Records go into real IndexedDB, in a
database created for that run.

The site build changes Motion's source in exactly two ways, and fails if either
stops matching:

1. `window.location` in the content script becomes the synthetic page address,
   because a frame cannot be on another host.
2. The adapter's host list (`src/core/adapters/d2lHosts.ts`) is swapped for
   `website/demo/hosts.ts`, which adds `lms.motion-demo.example`, a reserved
   host that cannot resolve.

Chrome's on-device model is always replaced by a lookup that answers the two
submit messages and starts every reply with "Scripted demo reply". Its proposals
pass through the real plan parser, tool guard and approval gate.

To add a step, add an entry to `SCENES` in `website/demo/scenes.ts`, plus a page
in `course.ts` if it needs one.

## Keeping it out of the extension

`website/` is a separate Vite project that the extension build never imports.
`verifyStorePackage` rejects any package containing the demo's files, host or
globals. `npm run test:site` copies the real demo output into a package and
checks that the gate refuses it.

## Building and publishing

```bash
npm run dev:site     # http://localhost:3300/motion/
npm run build        # the site tests compare against the extension build
npm run build:site   # emits .motion-site/
npm run test:site
```

Every page has a strict content security policy: scripts, styles, fonts and
images from the site only, and no connections.

`.github/workflows/site.yml` builds, tests and publishes on each push to `main`.
To publish by hand, with publisher authorization and an authenticated GitHub
CLI, run `node scripts/publish-site.mjs --publish`.

Publishing advances only the `gh-pages` branch and keeps its history. It
overwrites the files it built, removes old hashed files under `demo-assets/`,
and leaves every other file alone. A different Pages configuration stops it.

After changing the policy, check the public page while signed out, compare its
downloaded `privacy.md` with the source, and update `CHROMEWEBSTORE.md`.
