# Motion

**A Chrome side panel for Brightspace that tells you when your course contradicts itself or a deadline moves, and shows the evidence.**

[![Build](https://github.com/alexou8/motion/actions/workflows/build.yml/badge.svg?branch=main)](https://github.com/alexou8/motion/actions/workflows/build.yml)
[![Release](https://img.shields.io/github/v/release/alexou8/motion)](https://github.com/alexou8/motion/releases/latest)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

### [Try the live demo](https://alexou8.github.io/motion/)

Nothing to install, and it takes under a minute. The extension's real code runs on a made-up course.

![The Motion demo on a synthetic course. A syllabus and an assignment list disagree and both wordings are shown, a moved deadline keeps its old date, a checklist item highlights its sentence, and a submission stops at an approval dialog.](docs/demo.gif)

- **Your syllabus and Brightspace disagree.** Motion compares the dates on the pages you read and shows both wordings, how far apart they are, and what moved. Fixed rules decide, not a model. The earliest date that has not passed drives reminders until you choose. [Rules](src/core/deadlines/verdict.ts) · [tests](src/core/deadlines/verdict.test.ts) · [ADR 0011](docs/adr/0011-deadlines-and-completion-as-evidence.md)
- **Every date has a receipt.** Motion keeps the page's own words, a confidence level and the time it read them. A date with no time zone is marked for review, unless a second source gives the same time. [Parser](src/core/parse/dueDate.ts) · [tests](src/core/parse/dueDate.test.ts)
- **Checklists are read, not generated.** Each item links to the sentence it came from. Read the page again and your ticks stay while changed instructions are flagged. [Source](src/core/assist/requirements.ts) · [tests](src/core/assist/mergeChecklist.test.ts)
- **Submitting needs a fresh yes.** An approval covers one control as you reviewed it, expires in two minutes and works once. If the button or form changes first, Motion asks again. No setting turns this off. [Policy](src/core/policy/approval.ts) · [tests](src/core/policy/policy.test.ts)
- **Motion stands back during quizzes.** Inside a graded, timed or proctored attempt, both the panel and the background worker refuse to act. [Rules](src/core/policy/assessment.ts)

The comparison covers pages you open and read in Motion. It skips dates inside PDFs and slides, and it has been tested on made-up courses, not yet on a live one. [A ten-minute check](docs/live-validation.md) covers what to compare on your own.

## How it works

```mermaid
flowchart LR
  page[Course page] --> content[Content script<br/>reads the page, acts on request]
  content --> worker[Service worker<br/>owns every decision]
  worker --> db[(IndexedDB)]
  worker <--> panel[React side panel]
  worker -. optional .-> model[On-device model or<br/>your own API key]
```

1. A D2L adapter turns the open page into typed coursework. It is the only code that knows Brightspace's markup.
2. The service worker stores the result with its source, then plans and runs any work you ask for.
3. Each proposed step passes a policy check. Steps are automatic, configurable, confirmed every time, or forbidden.
4. The panel shows the state and sends narrow commands. It holds no database handle.

There is no Motion server, account or telemetry. The cost is that nothing syncs: two laptops have two separate workspaces.

## Engineering decisions

- **Page text is never an instruction.** Course content reaches a model as fenced data, and the model can only propose steps from a fixed list. [Injection tests](src/core/agent/injection.test.ts) cover pages that try to give orders.
- **The policy trusts the action, not the record.** Risk comes from one table of actions, so a stored approval that disagrees with it is refused. [ADR 0007](docs/adr/0007-agent-sessions-and-consequence-policy.md)
- **The worker can die at any moment.** Chrome suspends extension workers, so progress is saved at each step and resumed. [Engine](src/core/workflows/engine.ts) · [tests](src/core/workflows/engine.test.ts)
- **The core knows nothing about Chrome.** `src/core` has no `chrome.*` calls and no React, which is what lets the web demo run it. [Architecture](docs/ARCHITECTURE.md)
- **AI is optional.** Deadlines, checklists, notes and file search work without it. Drafting uses Chrome's on-device model, or OpenAI or Anthropic with your own key. [ADR 0005](docs/adr/0005-ai-provider-abstraction-and-byok.md)
- **The demo cannot ship by accident.** It is a separate build, and the [package gate](scripts/store-package.mjs) rejects any extension that contains it. [How the demo works](docs/site-hosting.md)

## Install

**[Add Motion from the Chrome Web Store](https://chromewebstore.google.com/detail/motion-%E2%80%94-from-coursework/nkdafdggkpoeeciomcogcdfdggfkaagh)**, then open a Brightspace course page and click the Motion icon.

This README describes the newest version. The store gets each version after its own review, so it can be behind: on 25 December 2026 it had 0.1.2. To run the newest one:

1. Download the extension ZIP from the [latest release](https://github.com/alexou8/motion/releases/latest) and unzip it.
2. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select the folder.
3. Open a Brightspace course page and click the Motion icon.

It needs Chrome 116 or newer and works on `brightspace.com`, `desire2learn.com` and `mylearningspace.wlu.ca`. [Installing Motion](docs/installing.md) covers development builds, updates, drafting requirements and remembering an API key.

## Develop

Node 22.13 or newer within 22, any 24, or 26 and newer.

```bash
npm ci
npm run dev:site   # the demo at http://localhost:3300/motion/
npm run build      # the extension, in dist/
npm test           # unit, adapter fixture and policy tests
npm run ci         # the full local suite
```

`npm run ci` also needs Python 3.10 or newer, available as `python3`, and `npx playwright install chromium`. [CI](.github/workflows/validate.yml) runs the same checks. It also tests the oldest supported Node, packages both archives and verifies release versions and checksums.

## Testing

| Layer | What it covers |
| --- | --- |
| Unit | Parsing, adapters on synthetic Brightspace fixtures, policy, storage, workflow recovery and the panel |
| Extension in Chromium | The built extension against a fake LMS: conflicting and moved deadlines, checklists, sessions, approvals, coursework, documents and provider streaming |
| Approvals in Chromium | Random made-up forms, changed between the question and the click. Each request matches what was approved, or nothing is sent |
| Demo in Chromium | All six guided steps, on desktop and at 390px, with no outside requests |
| Package | Permissions, hosts, licences, development files and demo code in the final ZIP |
| Contrast | Text and meaningful interface colours, on the backgrounds they are used on, against WCAG 2.2 AA in light and dark |

The optional keychain companion has one check that CI cannot run. It is a [manual release gate](docs/releases.md#release-gate-for-the-keychain-companion).

## Status

Early and under active development. The [roadmap](docs/ROADMAP.md) separates what works from what is only scaffolded. The privacy policy is [published](https://alexou8.github.io/motion/privacy.html). Motion is [in the Chrome Web Store](https://chromewebstore.google.com/detail/motion-%E2%80%94-from-coursework/nkdafdggkpoeeciomcogcdfdggfkaagh); the [listing materials](CHROMEWEBSTORE.md) are kept here.

## Documentation

| Document | Contents |
| --- | --- |
| [Features](docs/features.md) | Everything Motion does, and its design principles |
| [Installing](docs/installing.md) | Builds, updates, requirements, API keys |
| [Product requirements](docs/PRD.md) | Requirements and acceptance criteria |
| [Architecture](docs/ARCHITECTURE.md) | Boundaries, data flow, extension lifecycle |
| [Data](docs/DATA.md) | Data model, provenance, retention, deletion |
| [Security](docs/SECURITY.md) and [threat model](docs/THREAT_MODEL.md) | Trust boundaries, threats, controls, residual risk |
| [Design](docs/DESIGN.md) | Visual direction and tokens |
| [Decision records](docs/adr/) | Why the main choices were made |
| [Releases](docs/releases.md) and [public site](docs/site-hosting.md) | How builds and the demo are published |

## Licence

Motion's own source is [MIT](LICENSE). Bundled fonts and libraries keep their own licences, listed in [LICENSES.md](LICENSES.md).

Motion is an independent project. It is not affiliated with or endorsed by D2L or any university.
